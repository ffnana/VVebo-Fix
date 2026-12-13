// VVebo 原生播放测试 native17。接口映射参照 suiyuran/stash 的 fix-vvebo-user-timeline.js。
// 诊断仅输出固定标记、条数、HTTP 状态和数字错误码。
(function () {
  const accountKey = 'vvebo_local_self_uid';
  const verbose = false; // 排查主页和翻页问题时可改为 true。

  function report(message) {
    console.log('[VVebo] ' + message);
    return {};
  }

  function localId(index) {
    return 8800000000000000 + Number(sample.slice(-13)) * 10 + (9 - index);
  }

  function detailTarget(url) {
    if (!sample || !cardPath.test(url)) return null;
    const parts = url.slice(url.indexOf('?') + 1).split('&');
    const keys = parts.filter(part => /^(?:id|mid|mblogid|bid)=/.test(part));
    if (!keys.length) return null;
    const values = keys.map(part => part.slice(part.indexOf('=') + 1));
    for (let index = 0; index <= (cardsMode ? 4 : 0); index++) {
      const id = index ? String(localId(index)) : sample;
      const bid = shortMid(id);
      if (values.every(value => value === id || value === bid)) return {index, parts};
    }
    return null;
  }

  // 用 Surge 请求编号配对详情，避免快速切换时把另一段的响应交给当前卡片。
  function requestKey() {
    const id = String($request.id || '');
    return /^[a-zA-Z0-9_-]{1,96}$/.test(id) ? 'vvebo_card_' + id : '';
  }

  function selectedCard() {
    const key = requestKey();
    if (!key || !cardsMode) return 0;
    try {
      const raw = $persistentStore.read(key);
      if (!raw) return 0;
      $persistentStore.write(null, key);
      const saved = JSON.parse(raw);
      const age = Date.now() - saved.time;
      if (saved.sample === sample && age >= 0 && age < 60000 &&
          Number.isInteger(saved.index) && saved.index >= 1 && saved.index <= 4) return saved.index;
    } catch (_) { /* 无配对信息时显示原帖。 */ }
    return 0;
  }

  function cardRequest(url) {
    if (!cardsMode || $request.method !== 'GET') return {};
    const target = detailTarget(url);
    if (!target || !target.index) return {};
    const {index, parts} = target;
    const isDetail = detailPath.test(url);
    let paired = false;
    if (isDetail && requestKey()) {
      const saved = JSON.stringify({sample, index, time: Date.now()});
      try { paired = !!$persistentStore.write(saved, requestKey()); } catch (_) { /* 回退到原帖。 */ }
    }
    const query = parts.map(part => {
      if (/^(?:id|mid)=/.test(part)) return part.split('=')[0] + '=' + sample;
      if (/^(?:bid|mblogid)=/.test(part)) return part.split('=')[0] + '=' + shortMid(sample);
      return part;
    });
    report('native17 card ' + (isDetail ? 'detail paired=' + Number(paired) : 'comments') + ' item=' + (index + 1));
    return {url: url.slice(0, url.indexOf('?') + 1) + query.join('&')};
  }

  function rewriteRequest(url) {
    if (url.startsWith(gridRoot)) return gridImage(url.slice(gridRoot.length));
    if (cardPath.test(url)) return cardRequest(url);
    if (/^https:\/\/api\.weibo\.cn\/__vvebo_probe__\//.test(url)) return {response: {status: 410}};
    const match = url.match(/[?&]uid=([1-9]\d*)(?:&|$)/);
    if (url.indexOf('/2/remind/unread_count?') >= 0) {
      if (match && $persistentStore.read(accountKey) !== match[1]) {
        $persistentStore.write(match[1], accountKey);
      }
      return {};
    }
    // 仅在没有其他目标标识时，沿用原模块的本人主页回退逻辑。
    if (!match && /[?&](?:uid|screen_name|id|user_id|containerid)=[^&]+/.test(url)) {
      return report('target=unknown');
    }
    const uid = match ? match[1] : $persistentStore.read(accountKey);
    if (!uid || !/^[1-9]\d*$/.test(uid)) return report('target=missing');

    const params = url.slice(url.indexOf('?') + 1).split('&');
    const hasCursor = params.some(param => param.startsWith('since_id='));
    const query = params.filter(param => param && !param.startsWith('containerid='))
      .map(param => hasCursor ? param : param.replace(/^max_id=/, 'since_id='));
    query.push('containerid=230413' + uid + '_-_WEIBO_SECOND_PROFILE_WEIBO');
    if (verbose) report(match ? 'target=uid' : 'target=self-cache');
    return { url: 'https://api.weibo.cn/2/profile/statuses/tab?' + query.join('&') };
  }

  function shortCode(item) {
    if (!item) return '';
    const url = typeof item === 'string' ? item : item.short_url || item.url_short || item.id;
    const match = typeof url === 'string' && url.match(/^https?:\/\/t\.cn\/([a-z0-9]{4,24})\/?$/i);
    return match ? match[1] : '';
  }

  function asList(value) {
    return Array.isArray(value) ? value.filter(Boolean) : [];
  }

  const fields = ['stream_url_hd', 'stream_url', 'mp4_hd_url', 'mp4_sd_url',
    'mp4_hd_mp4', 'mp4_ld_mp4', 'mp4_720p_mp4', 'mp4_sd_mp4', 'videoSrc', 'video_url'];

  function playbackSlots(item) {
    if (!item || typeof item !== 'object') return [];
    const sources = [item.media_info, item.urls, item].filter(Boolean);
    const slots = [];
    function add(obj, key) {
      const value = obj && obj[key];
      if (typeof value === 'string' && /^(?:https?:)?\/\//i.test(value.trim())) {
        slots.push({obj, key, value: value.trim()});
      }
    }
    for (const source of sources) {
      for (const key of fields) add(source, key);
      for (const entry of asList(source.playback_list)) {
        add(entry.play_info, 'url');
      }
    }
    return slots;
  }

  function videoId(value) {
    if (typeof value !== 'string') return '';
    const decoded = value.replace(/%253a|%3a/ig, ':');
    const found = decoded.match(/(?:^|[^a-z0-9])((?:1034|2017607):(?:\d{16,24}|[a-f0-9]{32}))(?![a-z0-9])/i);
    return found ? found[1] : '';
  }

  const args = typeof $argument === 'string' ? $argument.split('|') : [];
  const sample = /^[1-9]\d{7,21}$/.test(args[0]) ? args[0] : '';
  const gridMode = args[1] === 'grid';
  const gridRoot = 'https://api.weibo.cn/__vvebo_grid__/';
  const cardsMode = args[1] === 'cards' || gridMode;
  const detailPath = /^https:\/\/api\.weibo\.cn\/2\/statuses\/show(?:\.json)?(?:\?|$)/;
  const cardPath = /^https:\/\/api\.weibo\.cn\/2\/(?:statuses\/show|comments\/(?:show|build_comments))(?:\.json)?\?/;

  function identity(item) {
    if (!item || typeof item !== 'object') return '';
    for (const key of ['object_id', 'oid', 'fid', 'page_id', 'id', 'long_url', 'url', 'scheme']) {
      const id = videoId(item[key]);
      if (id) return id;
    }
    return '';
  }

  function streamURL(value) {
    if (typeof value !== 'string') return '';
    const url = value.trim().replace(/^(?:http:)?\/\//i, 'https://');
    if (!/^https:\/\/(?:[a-z0-9-]+\.)+(?:weibocdn\.com|weibo\.cn|weibo\.com|sinaimg\.cn)\/[^\s\\]+$/i.test(url)) return '';
    return /\.(?:mp4|m3u8|m4v)(?:\?|$)/i.test(url) || /^https:\/\/[\w.-]+\.weibocdn\.com\//i.test(url) ? url : '';
  }

  // 只比较内存里的地址。
  function addressKey(url) {
    return url.trim().replace(/^https?:/i, '').split('#')[0];
  }

  // 某些短链记录共用一个卡片编号，优先取各自播放页中的 fid。
  function videoIds(post, codes) {
    const records = asList(post.url_struct);
    return codes.map(code => {
      const matches = records.filter(item => shortCode(item) === code);
      const links = matches.map(item => videoId(item.long_url)).filter(Boolean);
      const ids = new Set(links.length ? links : matches.map(identity).filter(Boolean));
      return ids.size === 1 ? [...ids][0] : '';
    });
  }

  function mixedVideos(post) {
    const mix = post.mix_media_info || {};
    const items = asList(Array.isArray(mix) ? mix : mix.items);
    const videos = items.filter(item => item.type === 'video');
    return videos.length ? videos : asList(post.pics).filter(item => item.type === 'video');
  }

  function localVideo(videos, codes, index, oid, slots) {
    const matches = videos.filter(item => {
      const code = shortCode(item) || shortCode(item.data);
      const id = identity(item) || identity(item.data);
      return (code && code === codes[index]) || (oid && id === oid);
    });
    if (matches.length > 1) return null;
    const ordered = !codes.length || (videos.length === codes.length && videos.every((item, i) => {
      const code = shortCode(item) || shortCode(item.data);
      return !code || code === codes[i];
    }));
    const entry = matches[0] || (ordered && videos[index]);
    if (!entry) return null;
    const data = entry.data || entry;
    const card = data.page_info || data;
    for (const item of [entry, data, card]) {
      const code = shortCode(item);
      const id = identity(item);
      if (code && codes[index] && code !== codes[index]) return null;
      if (id && oid && id !== oid) return null;
    }
    const paths = new Set(slots.map(slot => addressKey(slot.value).split('?')[0]));
    for (const slot of playbackSlots(card)) {
      const stream = streamURL(slot.value);
      if (stream && !paths.has(addressKey(stream).split('?')[0])) return {card, stream};
    }
    return null;
  }

  function publicStream(info, slots) {
    const urls = info.urls || {};
    const choices = [urls['高清 720P'], info.stream_url, urls['高清 1080P'], ...Object.values(urls)];
    const paths = new Set(slots.map(slot => addressKey(slot.value).split('?')[0]));
    for (const choice of choices) {
      const url = streamURL(choice);
      if (!/^https:\/\/(?:[a-z0-9-]+\.)+(?:weibocdn\.com|sinaimg\.cn)\/[^?#]+\.mp4(?:\?|$)/i.test(url)) continue;
      if (!paths.has(addressKey(url).split('?')[0])) return url;
    }
    return '';
  }

  function updateCover(card, value) {
    if (typeof value !== 'string') return 0;
    const cover = value.replace(/^(?:http:)?\/\//i, 'https://');
    if (!/^https:\/\/(?:[a-z0-9-]+\.)+sinaimg\.cn\/[^\s\\?#]+\.(?:jpe?g|png|webp)(?:\?[^\s\\]*)?$/i.test(cover)) return 0;
    if (card.page_pic && typeof card.page_pic === 'object') card.page_pic.url = cover;
    else card.page_pic = cover;
    const media = card.media_info || {};
    for (const info of [card.pic_info, media.big_pic_info]) {
      if (!info || typeof info !== 'object') continue;
      if (typeof info.url === 'string') info.url = cover;
      for (const size of Object.values(info)) {
        if (size && typeof size.url === 'string') size.url = cover;
      }
    }
    return 1;
  }

  function updateCard(card, oid, code, info) {
    if (!oid) return;
    const media = card.media_info || {};
    const rawId = String(info.media_id || '');
    const mediaId = /^\d{16,24}$/.test(rawId) && (typeof info.media_id === 'string' ||
      Number.isSafeInteger(info.media_id)) ? rawId : oid.split(':')[1];
    const page = 'https://video.weibo.com/show?fid=' + oid;
    card.object_id = oid;
    card.oid = oid;
    card.page_id = oid;
    card.page_url = page;
    if (code) card.short_url = 'https://t.cn/' + code;
    for (const node of [card, media]) {
      for (const key of ['id', 'idstr', 'fid', 'object_id', 'oid', 'page_id', 'video_id']) {
        if (videoId(node[key])) node[key] = oid;
      }
      if (typeof node.h5_url === 'string') node.h5_url = page;
      if (code && typeof node.url_short === 'string') node.url_short = card.short_url;
      if (typeof node.media_id === 'number') {
        if (Number.isSafeInteger(Number(mediaId))) node.media_id = Number(mediaId);
      } else if (node === media || typeof node.media_id === 'string') node.media_id = mediaId;
    }
    const duration = Math.floor(Number(info.duration_time));
    if (duration > 0 && Number.isFinite(duration)) {
      media.duration = typeof media.duration === 'string' ? String(duration) : duration;
    }
  }

  // 只把比较用的摘要保存在本机。忽略签名、时效等查询参数。
  function fingerprint(value) {
    if (!value) return '';
    const path = addressKey(value).split('?')[0];
    let hash = 2166136261;
    for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 16777619);
    return hash.toString(16);
  }

  function renderVideo(data, post, slots, turn, stream, info, source) {
    for (const slot of slots) slot.obj[slot.key] = stream;
    const card = post.page_info;
    updateCard(card, turn.oid, turn.code, info);
    const cover = updateCover(card, info.cover_image);
    const image = cover && (card.page_pic.url || card.page_pic);
    const current = [turn.oid, stream, image].map(fingerprint);
    const changes = current.map((value, i) => {
      const old = turn.previous[i];
      return old && value ? Number(value !== old) : '-';
    });
    // 临时段号用来区分详情正文和视频卡片是否分别刷新。
    if (typeof post.text === 'string') post.text += '\n〔视频 ' + turn.name + '〕';
    const body = JSON.stringify(data);
    turn.save(true, current);
    report(turn.label + ' source=' + source + ' swap=1 cover=' + cover +
      ' newId=' + changes[0] + ' newVideo=' + changes[1] + ' newCover=' + changes[2]);
    return {body};
  }

  // 微博 H5 公开播放信息。只传视频编号，不复制 VVebo 请求头、查询参数或正文。
  function requestVideo(oid, slots, callback) {
    const origin = 'https://h5.video.weibo.com';
    const page = '/show/' + oid;
    const options = {
      url: origin + '/api/component?page=' + encodeURIComponent(page),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: origin, Referer: origin + page, 'page-referer': page
      },
      body: 'data=' + encodeURIComponent(JSON.stringify({Component_Play_Playinfo: {oid}})),
      timeout: 3, 'auto-cookie': false, 'auto-redirect': false
    };
    $httpClient.post(options, (error, response, body) => {
      if (error || !response) return callback('network-error');
      if (Number(response.status) !== 200) return callback('http=' + Number(response.status));
      let info;
      try {
        const payload = JSON.parse(body);
        info = payload && payload.data && payload.data.Component_Play_Playinfo;
      } catch (_) {
        return callback('invalid-data');
      }
      if (!info) return callback('no-info');
      if (info.oid !== oid || info.object_type !== 'video') return callback('id-mismatch');
      if (info.is_paid) return callback('paid');
      const stream = publicStream(info, slots);
      if (!stream) return callback('no-distinct-mp4');
      callback(null, stream, info);
    });
  }

  function fetchVideo(data, post, oid, slots, turn) {
    requestVideo(oid, slots, (error, stream, info) => {
      let result;
      if (!error) {
        try {
          result = renderVideo(data, post, slots, turn, stream, info, 'h5');
        } catch (_) { error = 'invalid-data'; }
      }
      if (error) {
        turn.save(false);
        result = report(turn.label + ' source=h5 main=' + slots.length + ' swap=0 ' + error);
      }
      $done(result);
    });
  }

  function isSample(post) {
    return sample && post && !post.deleted && !post.is_deleted &&
      [post.idstr, post.mid, post.id].some(id => String(id) === sample);
  }

  // 仅样本详情请求轮换，比较上次成功写入的视频卡片。
  function nextTurn(count, pictures, codes, oids) {
    const key = 'vvebo_native9_turn';
    const now = Date.now();
    const size = count + Number(pictures);
    function readTurn() {
      try {
        return JSON.parse($persistentStore.read(key) || 'null');
      } catch (_) { return null; }
    }
    const last = readTurn();
    const age = last ? now - last.time : -1;
    const valid = last && last.sample === sample && last.count === count && last.size === size &&
      Number.isInteger(last.index) && last.index >= 0 && last.index < size && age >= 0 && age < 1800000;
    // 合并短时间内的重复加载。单段失败后重试一次，再继续下一段。
    const repeat = valid && age < 1500;
    const retry = valid && last.retry;
    let index = 1;
    if (valid) index = repeat || retry ? last.index : (last.index + 1) % size;
    const name = index === count ? 'photo' : (index + 1) + '/' + count;
    const distinct = new Set(oids.filter(Boolean)).size;
    const label = 'native17 detail item=' + name + ' ids=' + distinct + ' photos=' + Number(pictures);
    const previous = valid && Array.isArray(last.fingerprints) ? last.fingerprints : [];
    function save(success, fingerprints) {
      if (repeat && !success) return;
      try {
        const current = readTurn();
        if (current && current.time > now && current.time <= Date.now()) return;
        if (!success && current && current.sample === sample && current.index === index &&
          current.time >= now - 1500 && !current.retry) return;
        const state = {sample, count, size, index, time: repeat ? last.time : now, retry: !success && !retry,
          fingerprints: fingerprints || (success ? [] : previous)};
        $persistentStore.write(JSON.stringify(state), key);
      } catch (_) { /* 本次仍然可以播放。 */ }
    }
    return {index, name, label, save, previous, code: codes[index], oid: oids[index]};
  }

  function photoIds(post) {
    const ids = asList(post.pic_ids).slice();
    if (!ids.length && post.pic_infos && typeof post.pic_infos === 'object' && !Array.isArray(post.pic_infos)) {
      ids.push(...Object.keys(post.pic_infos));
    }
    if (!ids.length && Number(post.pic_num) === 1) {
      const candidates = asList(post.mix_media_ids).filter(item =>
        typeof item === 'string' && /^[a-z0-9_-]{18,48}$/i.test(item));
      if (candidates.length === 1) return candidates;
    }
    return ids;
  }

  // 仅移除混排视频的短链，保留正文中其他链接和图片信息。
  function removeVideoLinks(post, codes) {
    if (Array.isArray(post.url_struct)) {
      post.url_struct = post.url_struct.filter(item => !codes.includes(shortCode(item)));
    }
    for (const key of ['text', 'text_raw']) {
      const text = post[key];
      if (typeof text !== 'string' || /<a\s/i.test(text)) continue;
      post[key] = text.replace(/https?:\/\/t\.cn\/([a-z0-9]{4,24})\/?(?![a-z0-9_/?#])/gi,
        (url, code) => codes.includes(code) ? '' : url).trim();
    }
  }

  function pictureView(post, codes) {
    const ids = photoIds(post);
    const pics = asList(post.pics).filter(pic => pic.type !== 'video');
    if (!ids.length && !pics.length && !asList(post.pic_urls).length &&
      !post.original_pic && !post.thumbnail_pic && !post.bmiddle_pic) return null;
    const view = {...post};
    delete view.page_info;
    delete view.mix_media_info;
    delete view.mix_media_ids;
    if (Array.isArray(view.pics)) view.pics = pics;
    if (ids.length) view.pic_ids = ids;
    view.pic_num = Math.max(ids.length, pics.length, asList(view.pic_urls).length, 1);
    removeVideoLinks(view, codes);
    return view;
  }

  // 微博短编号按每七位十进制数分组，后续分组补齐四位。
  function shortMid(id) {
    const alphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const digits = String(id);
    let result = '';
    for (let end = digits.length; end > 0; end -= 7) {
      let value = Number(digits.slice(Math.max(0, end - 7), end));
      let part = '';
      do {
        part = alphabet[value % 62] + part;
        value = Math.floor(value / 62);
      } while (value);
      result = (end > 7 ? part.padStart(4, '0') : part) + result;
    }
    return result;
  }

  // 只调整附加卡片的时间，保留微博时间字符串的时区和格式。
  function cardTime(value, seconds) {
    if (typeof value !== 'string') return value;
    const parts = value.match(/^\w{3} (\w{3}) (\d{1,2}) (\d\d:\d\d:\d\d) ([+-]\d{4}) (\d{4})$/);
    if (!parts) return value;
    const stamp = Date.parse(parts[2] + ' ' + parts[1] + ' ' + parts[5] + ' ' + parts[3] + ' GMT');
    if (!Number.isFinite(stamp)) return value;
    const utc = new Date(stamp + seconds * 1000).toUTCString().split(' ');
    return [utc[0].slice(0, 3), utc[2], utc[1], utc[4], parts[4], utc[3]].join(' ');
  }

  function playbackRow(post, index, codes, oids, stream, info, beforeOriginal) {
    const card = JSON.parse(JSON.stringify(post.page_info));
    for (const slot of playbackSlots(card)) slot.obj[slot.key] = stream;
    if (!updateCover(card, info.cover_image)) return null;
    updateCard(card, oids[index], codes[index], info);
    const id = localId(index);
    const bid = shortMid(id);
    const title = '〔本地视频 ' + (index + 1) + '/' + codes.length + '〕';
    const offset = beforeOriginal ? codes.length - index : -index;
    const row = {
      ...post,
      id: typeof post.id === 'string' ? String(id) : id, idstr: String(id),
      mid: typeof post.mid === 'number' ? id : String(id), mblogid: bid, bid,
      created_at: cardTime(post.created_at, offset),
      text: title, text_raw: title, page_info: card, pic_num: 0, pic_ids: [], url_struct: [],
      comments_count: 0, reposts_count: 0, attitudes_count: 0,
      isLongText: false, favorited: false, can_edit: false
    };
    for (const key of ['pic_infos', 'pic_urls', 'pics', 'thumbnail_pic', 'bmiddle_pic', 'original_pic',
      'mix_media_ids', 'mix_media_info', 'retweeted_status', 'longText', 'longTextContent',
      'textLength', 'text_tag_tips', 'isTop', 'label', 'title', 'buttons', 'scheme', 'url_objects',
      'annotations', 'page_url', 'share_url', 'status_url', 'status_title', 'is_show_bulletin']) {
      delete row[key];
    }
    const record = asList(post.url_struct).find(item => shortCode(item) === codes[index]);
    if (record) row.url_struct = [{...record, object_id: oids[index]}];
    return row;
  }

  // 在详情日志中带上最近一次命中样本的主页统计，按样本编号和时间核对。
  const profileKey = 'vvebo_native17_profile';
  function recordProfile(stats) {
    report('native17 profile ' + profileSummary(stats));
    try {
      $persistentStore.write(JSON.stringify({...stats, sample, time: Date.now()}), profileKey);
    } catch (_) { /* 统计写入失败时照常返回时间线。 */ }
  }

  function profileSummary(stats) {
    return 'videos=' + stats.videos + ' ids=' + stats.ids + ' main=' + stats.main +
      ' added=' + stats.added + ' pending=' + stats.pending + ' dates=' + stats.dates;
  }

  function lastProfile() {
    try {
      const stats = JSON.parse($persistentStore.read(profileKey) || 'null');
      if (!stats || stats.sample !== sample) return 'profile=none';
      const age = Math.floor((Date.now() - stats.time) / 1000);
      if (!Number.isSafeInteger(age) || age < 0 || age > 600) return 'profile=expired';
      if (['videos', 'ids', 'main', 'added', 'pending', 'dates'].every(key => Number.isSafeInteger(stats[key]))) {
        return 'profile=' + age + 's ' + profileSummary(stats);
      }
    } catch (_) { /* 详情页独立于本地统计。 */ }
    return 'profile=unknown';
  }

  function imageAddress(value) {
    const raw = typeof value === 'string' ? value : value && value.url;
    if (typeof raw !== 'string') return '';
    const url = raw.trim().replace(/^(?:http:)?\/\//i, 'https://');
    return /^https:\/\/(?:[a-z0-9-]+\.)+sinaimg\.(?:cn|com)\/[^\s\\?#]+\.(?:jpe?g|png|webp|gif)(?:\?[^\s\\]*)?$/i.test(url) ? url : '';
  }

  function variant(url, size) {
    // 仅替换微博公开图片的标准尺寸路径，带查询参数的资源沿用其完整地址。
    return url.replace(/^(https:\/\/wx[1-4]\.sinaimg\.cn\/)(?:large|original|thumbnail|bmiddle|mw\d+|orj\d+|thumb\d+)(\/[\w-]+\.(?:jpe?g|png|webp|gif))$/i,
      (_, host, file) => host + size + file);
  }

  function pictureSizes(pid, url, info) {
    const source = [info.original, info.largest, info.large, info.bmiddle, info.thumbnail, info]
      .find(size => size && Number(size.width) > 0 && Number(size.height) > 0);
    // 常见微博图片编号末尾包含按 36 进制编码的宽高。缺少尺寸时给网格方形占位。
    const encoded = pid.match(/[jpg]3([0-9a-z]{3})([0-9a-z]{3})[0-9a-z]{3}$/i);
    const w = Number(source && source.width) || (encoded && parseInt(encoded[1], 36)) || 440;
    const h = Number(source && source.height) || (encoded && parseInt(encoded[2], 36)) || 440;
    function size(key, path, limit) {
      const saved = info[key];
      const scale = limit ? Math.min(1, limit / w) : 1;
      return {
        url: imageAddress(saved) || variant(url, path),
        width: Number(saved && saved.width) || Math.max(1, Math.round(w * scale)),
        height: Number(saved && saved.height) || Math.max(1, Math.round(h * scale))
      };
    }
    const thumbnail = size('thumbnail', 'thumbnail', 120);
    const bmiddle = size('bmiddle', 'bmiddle', 440);
    const large = size('large', 'large');
    const original = size('original', 'large');
    return {...info, pid, pic_id: pid, pic_status: 0, photo_tag: 0, width: w, height: h,
      url: bmiddle.url, thumbnail, bmiddle, middleplus: size('middleplus', 'mw690', 690), large, original,
      largest: size('largest', 'large'), mw2000: size('mw2000', 'mw2000', 2000),
      thumbnail_pic: thumbnail.url, bmiddle_pic: bmiddle.url, original_pic: original.url};
  }

  // 保留实际图片的多尺寸信息。老接口有时仅在“查看图片”记录里提供它。
  function photoTile(post, pid, index) {
    const records = [post, ...asList(post.url_struct)];
    const record = records.find(item => item.pic_infos && item.pic_infos[pid]);
    const pic = asList(post.pics).find(item => item.pid === pid || item.pic_id === pid);
    const info = (record && record.pic_infos[pid]) || pic || {};
    const legacy = asList(post.pic_urls)[index];
    const options = [info.large, info.original, info.largest, info.bmiddle, info.thumbnail, info.url,
      pic && pic.url, legacy && legacy.thumbnail_pic];
    if (index === 0) options.push(post.original_pic, post.bmiddle_pic, post.thumbnail_pic);
    const url = options.map(imageAddress).find(Boolean) || 'https://wx1.sinaimg.cn/large/' + pid + '.jpg';
    return pictureSizes(pid, url, {...info, type: info.type || 'pic'});
  }

  function legacyPicture(pic) {
    return {pid: pic.pid, pic_id: pic.pic_id, thumbnail_pic: pic.thumbnail_pic,
      bmiddle_pic: pic.bmiddle_pic, original_pic: pic.original_pic};
  }

  // 一份混排列表供支持视频的客户端读取，同时提供旧版网格使用的封面及动态图片字段。
  function gridView(post, codes, oids, rows) {
    const order = asList(post.mix_media_ids);
    if (order.length > 9 || rows.slice(1).some(row => !row)) return null;
    const items = [], pics = [], infos = Object.create(null), ids = [];
    let photoIndex = 0;
    for (const item of order) {
      const code = shortCode(item);
      const index = codes.indexOf(code);
      if (index < 0) {
        const pid = typeof item === 'string' ? item : item.pic_id || item.id;
        if (typeof pid !== 'string' || !/^[a-z0-9][a-z0-9_-]{7,63}$/i.test(pid) || infos[pid]) return null;
        const photo = photoTile(post, pid, photoIndex++);
        items.push({type: 'pic', id: pid, data: photo});
        pics.push(photo);
        infos[pid] = photo;
        ids.push(pid);
        continue;
      }
      const card = index === 0 ? post.page_info : rows[index].page_info;
      const url = imageAddress(card.page_pic);
      const stream = playbackSlots(card).map(slot => streamURL(slot.value)).find(Boolean);
      const cover = url.split('?')[0].match(/\/([a-z0-9_-]+)\.[a-z0-9]+$/i);
      if (!cover || !stream || !oids[index] || infos[cover[1]]) return null;
      const pid = cover[1];
      const tile = pictureSizes(pid, url, {video_object_id: oids[index]});
      ids.push(pid);
      infos[pid] = {...tile, type: 'livephoto', video: stream, video_hd: stream};
      pics.push({...tile, type: 'video', videoSrc: stream, object_id: oids[index]});
      items.push({type: 'video', id: typeof item === 'string' ? item : card.short_url, data: card});
    }
    if (items.length !== photoIndex + codes.length || photoIndex < photoIds(post).length ||
        Number(post.pic_num) > photoIndex) return null;
    const view = {...post, mix_media_info: {items}, pics, pic_infos: infos, pic_ids: ids,
      pic_num: ids.length, pic_urls: pics.map(legacyPicture), thumbnail_pic: pics[0].thumbnail_pic,
      bmiddle_pic: pics[0].bmiddle_pic, original_pic: pics[0].original_pic};
    // 单视频卡片会占用整个媒体区域，构造完整网格后才移除它。
    delete view.page_info;
    removeVideoLinks(view, codes);
    return view;
  }

  // 主页和详情分别登记本次样本的公开图片。带参数的地址沿用原值。
  const publicImage = /^https:\/\/wx[1-4]\.sinaimg\.cn\/(?:large|original|thumbnail|bmiddle|mw\d+|orj\d+|thumb\d+)\/[\w-]{8,64}\.(?:jpe?g|png|gif|webp)$/i;
  const imageSizes = ['thumbnail', 'bmiddle', 'middleplus', 'large', 'original', 'largest', 'mw2000'];
  const imageKey = source => 'vvebo_native17_' + source + '_images';

  function lastGrid(source) {
    try {
      const saved = JSON.parse($persistentStore.read(imageKey(source)) || 'null');
      if (!saved || saved.sample !== sample || !Array.isArray(saved.tiles)) return null;
      const age = Date.now() - saved.time;
      if (age >= 0 && age < 3600000) return saved;
    } catch (_) { /* 登记表不可用。 */ }
    return null;
  }

  // 各格单独写入，按登记时间核对上一次加载结果。
  function imageSummary(source) {
    const saved = lastGrid(source);
    if (!saved) return 'none';
    try {
      return saved.tiles.map((tile, i) => {
        const result = $persistentStore.read(imageKey(source) + '_' + i);
        if (result === saved.time + '_ok') return '+';
        if (result === saved.time + '_fail') return 'x';
        if (result === saved.time + '_pending') return '?';
        return Object.keys(tile).length ? '-' : '.';
      }).join('');
    } catch (_) { return 'unknown'; }
  }

  function staticGrid(grid) {
    delete grid.mix_media_info;
    delete grid.mix_media_ids;
    grid.pics = grid.pics.map(pic => {
      const photo = {...pic, type: 'pic'};
      for (const key of ['video', 'video_hd', 'videoSrc', 'video_object_id', 'object_id']) delete photo[key];
      grid.pic_infos[pic.pid] = photo;
      return photo;
    });
  }

  function routeGrid(grid, source) {
    const tiles = grid.pics.map(pic => {
      const urls = {};
      for (const size of imageSizes) {
        const url = pic[size].url;
        if (publicImage.test(url)) urls[size] = url;
      }
      return urls;
    });
    const count = tiles.filter(tile => tile.thumbnail).length;
    const saved = JSON.stringify({sample, tiles, time: Date.now()});
    try {
      if (!$persistentStore.write(saved, imageKey(source))) return 0;
    } catch (_) { return 0; }
    grid.pics.forEach((pic, i) => {
      const base = gridRoot + 'native17/' + source + '/';
      // pics 和 pic_infos 中各尺寸的对象来自同一份 pictureSizes。
      for (const [size, url] of Object.entries(tiles[i])) {
        pic[size].url = base + size + '/' + url.slice(url.lastIndexOf('/') + 1);
      }
      const links = {url: pic.bmiddle.url, thumbnail_pic: pic.thumbnail.url,
        bmiddle_pic: pic.bmiddle.url, original_pic: pic.original.url};
      Object.assign(pic, links);
      Object.assign(grid.pic_infos[pic.pid], links);
      const item = grid.mix_media_info.items[i];
      if (item.type === 'video' && tiles[i].bmiddle) {
        const cover = item.data.page_pic;
        const page_pic = typeof cover === 'string' ? links.url : {...cover, url: links.url};
        item.data = {...item.data, page_pic};
      }
      grid.pic_urls[i] = legacyPicture(pic);
      if (i === 0) {
        grid.thumbnail_pic = links.thumbnail_pic;
        grid.bmiddle_pic = links.bmiddle_pic;
        grid.original_pic = links.original_pic;
      }
    });
    return count;
  }

  function imageType(bytes) {
    if (!bytes || bytes.length < 12 || bytes.length > 4 * 1024 * 1024) return '';
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
    const tag = String.fromCharCode(...bytes.slice(0, 12));
    if (tag.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
    if (/^GIF8[79]a/.test(tag)) return 'image/gif';
    if (tag.startsWith('RIFF') && tag.endsWith('WEBP')) return 'image/webp';
    return '';
  }

  function gridImage(path) {
    const match = path.match(/^native17\/(profile|detail)\/([a-z0-9]+)\/([\w-]+\.\w+)(?:\?.*)?$/);
    const missing = {response: {status: 404}};
    if (!match || !gridMode || !sample || $request.method !== 'GET') return missing;
    const [, source, size, file] = match;
    if (!imageSizes.includes(size)) return missing;
    const saved = lastGrid(source);
    if (!saved) return missing;
    // 兼容从首图地址替换文件名的请求，源地址仍须逐项匹配登记表。
    const index = saved.tiles.findIndex(tile => tile && publicImage.test(tile[size]) && tile[size].endsWith('/' + file));
    if (index < 0) {
      report('native17 image ' + source + ' status=404');
      return missing;
    }
    const url = saved.tiles[index][size];
    const label = 'native17 image ' + source + ' tile=' + (index + 1) + ' size=' + size;
    const key = imageKey(source) + '_' + index;
    try { $persistentStore.write(saved.time + '_pending', key); } catch (_) { /* 继续加载图片。 */ }
    let finished = false;
    function received(error, response, bytes) {
      if (finished) return;
      finished = true;
      const code = Number(response && response.status) || 0;
      const type = !error && code === 200 && imageType(bytes);
      const status = type ? 200 : 502;
      try {
        const current = lastGrid(source);
        if (current && current.time === saved.time) {
          $persistentStore.write(saved.time + (type ? '_ok' : '_fail'), key);
        }
      } catch (_) { /* 统计失败时仍交付图片。 */ }
      report(label + ' http=' + code + ' status=' + status + ' bytes=' + (type ? bytes.length : 0));
      if (!type) return $done({response: {status}});
      const headers = {'Content-Type': type, 'Cache-Control': 'no-store'};
      $done({response: {status, headers, body: bytes}});
    }
    const options = {url, timeout: 4, 'binary-mode': true, 'auto-cookie': false, 'auto-redirect': false};
    try { $httpClient.get(options, received); } catch (_) { received(true); }
    return pending;
  }

  function expandProfile(data, converted) {
    const fallback = converted ? {body: JSON.stringify(data)} : {};
    if (!cardsMode || !sample) return fallback;
    const position = data.statuses.findIndex(isSample);
    if (position < 0) return fallback;
    return loadMedia(data, data.statuses[position], position, fallback);
  }

  function loadMedia(data, post, position, fallback) {
    const detail = position < 0;
    const statuses = detail ? [] : data.statuses;
    const codes = [...new Set(asList(post.mix_media_ids).map(shortCode).filter(Boolean))];
    const oids = videoIds(post, codes);
    const slots = playbackSlots(post.page_info);
    const stats = {videos: codes.length, ids: new Set(oids.filter(Boolean)).size,
      main: slots.length, added: 0, pending: 0, dates: 0};
    // 仅展开指定样本，最多并行查询四段。第一段使用主页已有播放信息。
    if (codes.length < 2 || codes.length > 5 || !slots.length) {
      if (detail) report('native17 grid detail fallback=incomplete');
      else recordProfile(stats);
      return fallback;
    }
    const existing = new Set();
    for (const item of statuses) {
      if (item) for (const value of [item.id, item.idstr, item.mid]) existing.add(String(value));
    }
    // 保留原页最后一条的真实编号，供客户端继续翻页。
    const beforeOriginal = position === statuses.length - 1 && position > 0;
    const rows = new Array(codes.length).fill(null);
    let remaining = codes.length - 1;
    let completed = false;
    function finish() {
      if (completed) return;
      completed = true;
      let result = fallback;
      try {
        const ready = rows.filter(row => row && !existing.has(row.idstr));
        const grid = gridMode && gridView(post, codes, oids, rows);
        if (grid) {
          const source = detail ? 'detail' : 'profile';
          const previous = detail ? ' profile=' + imageSummary('profile') + ' prevDetail=' + imageSummary('detail') : '';
          const routed = routeGrid(grid, source);
          if (!detail) staticGrid(grid);
          const body = JSON.stringify(data, (key, value) => value === post ? grid : value);
          result = {body};
          report('native17 grid ' + source + ' tiles=' + grid.pic_num +
            ' videos=' + codes.length + ' routed=' + routed + previous);
        } else if (!detail && ready.length) {
          if (gridMode) report('native17 grid profile fallback=cards ready=' + ready.length);
          const expanded = statuses.slice();
          expanded.splice(beforeOriginal ? position : position + 1, 0, ...ready);
          result = {body: JSON.stringify({...data, statuses: expanded})};
          stats.added = ready.length;
          stats.dates = new Set([post.created_at, ...ready.map(row => row.created_at)]).size - 1;
        }
      } catch (_) {
        report('native17 media conversion-error');
      }
      stats.pending = remaining;
      if (!detail) recordProfile(stats);
      else if (result === fallback) report('native17 grid detail fallback=original ready=' + rows.filter(Boolean).length);
      $done(result);
    }
    if (typeof setTimeout === 'function') setTimeout(finish, 4200);
    for (let index = 1; index < codes.length; index++) {
      let answered = false;
      function received(error, stream, info) {
        if (answered || completed) return;
        answered = true;
        try {
          if (!error) rows[index] = playbackRow(post, index, codes, oids, stream, info, beforeOriginal);
        } catch (_) { rows[index] = null; }
        if (--remaining === 0) finish();
      }
      if (!oids[index] || oids.indexOf(oids[index]) !== index || oids[index] === identity(post.page_info)) {
        received('invalid-id');
        continue;
      }
      try {
        requestVideo(oids[index], slots, received);
      } catch (_) { received('request-error'); }
    }
    return pending;
  }

  function cardDetail(post, data, index) {
    const codes = [...new Set(asList(post.mix_media_ids).map(shortCode).filter(Boolean))];
    const oids = videoIds(post, codes);
    const oid = oids[index];
    const slots = playbackSlots(post.page_info);
    const label = 'native17 card item=' + (index + 1) + '/' + codes.length;
    if (!slots.length || !oid || oids.indexOf(oid) !== index || oid === identity(post.page_info)) {
      return report(label + ' swap=0 no-match');
    }
    requestVideo(oid, slots, (error, stream, info) => {
      let result = {};
      if (!error) {
        try {
          const row = playbackRow(post, index, codes, oids, stream, info, false);
          if (row) {
            const original = {...post};
            removeVideoLinks(original, codes);
            if (original.text) row.text += '\n' + original.text;
            if (original.text_raw) row.text_raw += '\n' + original.text_raw;
            result = {body: JSON.stringify(data, (key, value) => value === post ? row : value)};
          } else error = 'no-cover';
        } catch (_) { error = 'invalid-card'; }
      }
      report(label + (error ? ' swap=0 ' + error : ' swap=1'));
      $done(result);
    });
    return pending;
  }

  function patchDetail(post, data, index) {
    if (cardsMode) {
      if (index) return cardDetail(post, data, index);
      if (gridMode) return loadMedia(data, post, -1, {});
      return report('native17 detail original slots=' + playbackSlots(post.page_info).length + ' ' + lastProfile());
    }
    const videos = mixedVideos(post);
    const codes = [...new Set(asList(post.mix_media_ids).map(shortCode).filter(Boolean))];
    const count = codes.length || videos.length;
    if (count < 2) return report('native17 detail swap=0 no-list');
    const picture = pictureView(post, codes);
    const oids = videoIds(post, codes);
    const turn = nextTurn(count, !!picture, codes, oids);
    if (turn.index === count) {
      // 详情可能包在 data/status/mblog 内，只替换选中的原帖。
      const body = JSON.stringify(data, (key, value) => value === post ? picture : value);
      turn.save(true);
      report(turn.label + ' pics=' + picture.pic_num);
      return {body};
    }
    if (turn.index === 0) {
      turn.save(true);
      return report(turn.label + ' source=original');
    }
    const oid = turn.oid;
    const main = post.page_info || {};
    if (oid && (oids.indexOf(oid) !== turn.index || identity(main) === oid || identity(main.media_info) === oid)) {
      turn.save(false);
      return report(turn.label + ' swap=0 duplicate-id');
    }
    let slots = playbackSlots(post.page_info);
    const local = localVideo(videos, codes, turn.index, oid, slots);
    if (local && !post.page_info && local.card.object_type === 'video') {
      post.page_info = local.card;
      slots = playbackSlots(post.page_info);
    }
    if (local && slots.length) {
      const pic = local.card.page_pic;
      const info = {cover_image: (pic && pic.url) || pic || local.card.cover_image,
        media_id: local.card.media_info && local.card.media_info.media_id,
        duration_time: local.card.media_info && local.card.media_info.duration};
      return renderVideo(data, post, slots, turn, local.stream, info, 'local');
    }
    if (oid && slots.length) {
      fetchVideo(data, post, oid, slots, turn);
      return pending;
    }
    turn.save(false);
    return report(turn.label + ' swap=0 main=' + slots.length + ' id=' + Number(!!oid));
  }

  function convert(response) {
    const isDetail = detailPath.test($request.url);
    const target = isDetail && detailTarget($request.url);
    if (isDetail && !target) return {};
    const index = isDetail ? selectedCard() || target.index : 0;
    const context = index ? 'native17 card item=' + (index + 1) + ' swap=0 ' :
      isDetail ? 'native17 detail swap=0 ' : '';
    if (response.status && response.status !== 200) return report(context + 'http=' + Number(response.status));
    let data;
    try {
      data = JSON.parse(response.body);
    } catch (_) {
      return report(context + 'invalid-json');
    }
    if (!data || typeof data !== 'object') return report(context + 'invalid-data');
    if (data.error || Number(data.error_code) || Number(data.ok) === 0) {
      const code = String(data.error_code || '');
      return report(context + 'api-error=' + (/^\d{1,10}$/.test(code) ? code : 'unknown'));
    }
    if (isDetail) {
      const root = data.data || {};
      const post = [data, root, data.status, root.status, data.mblog, root.mblog].find(isSample);
      return post ? patchDetail(post, data, index) : report(context + 'no-post');
    }
    if (Array.isArray(data.statuses)) return expandProfile(data, false);
    const page = Array.isArray(data.cards) ? data : data.data;
    if (!page || !Array.isArray(page.cards)) return report('no-cards');

    const statuses = [];
    let skipped = 0;
    function collect(cards, depth) {
      for (const card of cards) {
        if (!card || typeof card !== 'object') continue;
        if (Array.isArray(card.card_group) && card.card_group.length && depth < 8) {
          collect(card.card_group, depth + 1);
          continue;
        }
        if (card.card_type !== 9 && card.card_type !== '9') continue;
        const post = card.mblog;
        if (!post || !(post.idstr || post.id || post.mid)) {
          skipped++;
          continue;
        }
        if (post.isTop) post.label = '置顶';
        statuses.push(post);
      }
    }
    collect(page.cards, 0);
    const info = page.cardlistInfo || data.cardlistInfo || {};
    const cursor = info.since_id != null ? info.since_id : page.since_id;
    if (verbose || !statuses.length || skipped > 0) {
      report('cards=' + page.cards.length + ' posts=' + statuses.length +
        ' skipped=' + skipped + ' cursor=' + (cursor == null ? 'missing' : 'present'));
    }
    // 保留服务端的空页、提示和未知格式，避免把它们伪造成正常的空时间线。
    if (!statuses.length) return {};
    const result = { statuses, total_number: 100 };
    if (cursor != null) result.since_id = cursor;
    return expandProfile(result, true);
  }

  const pending = {}; // H5 回调负责完成详情响应。
  let result;
  try {
    result = typeof $response === 'undefined' ? rewriteRequest($request.url) : convert($response);
  } catch (_) {
    result = report('native17 conversion-error');
  }
  if (result !== pending) $done(result);
})();
