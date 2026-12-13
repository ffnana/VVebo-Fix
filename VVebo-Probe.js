// VVebo 原生播放测试 native8。接口映射参照 suiyuran/stash 的 fix-vvebo-user-timeline.js。
// 诊断仅输出固定标记、条数、HTTP 状态和数字错误码。
(function () {
  const accountKey = 'vvebo_local_self_uid';
  const verbose = false; // 排查主页和翻页问题时可改为 true。

  function report(message) {
    console.log('[VVebo] ' + message);
    return {};
  }

  function sampleDetail(url) {
    if (!sample || !detailPath.test(url)) return false;
    const ids = url.slice(url.indexOf('?') + 1).split('&').filter(part => /^(?:id|mid)=/.test(part));
    return ids.length > 0 && ids.every(part => part.slice(part.indexOf('=') + 1) === sample);
  }

  function rewriteRequest(url) {
    if (detailPath.test(url)) return {}; // 兼容旧模块的详情请求规则。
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

  const sample = typeof $argument === 'string' && /^[1-9]\d{7,21}$/.test($argument) ? $argument : '';
  const detailPath = /^https:\/\/api\.weibo\.cn\/2\/statuses\/show(?:\.json)?(?:\?|$)/;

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

  function videoIdAt(post, codes, index) {
    if (!codes[index]) return '';
    const records = asList(post.url_struct);
    const matching = records.filter(item => shortCode(item) === codes[index]);
    const ids = new Set(matching.map(identity).filter(Boolean));
    if (ids.size !== 1) return '';
    const oid = [...ids][0];
    const main = post.page_info;
    if (identity(main) === oid || identity(main && main.media_info) === oid) return '';
    if (records.some(item => shortCode(item) === codes[0] && identity(item) === oid)) return '';
    return oid;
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
    if (typeof card.page_pic === 'string') card.page_pic = cover;
    else if (card.page_pic && typeof card.page_pic.url === 'string') card.page_pic.url = cover;
    else return 0;
    return 1;
  }

  // 微博 H5 公开播放信息。只传视频编号，不复制 VVebo 请求头、查询参数或正文。
  function fetchVideo(data, post, oid, slots, turn) {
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
    const prefix = turn.label + ' source=h5 main=' + slots.length;
    function fallback(reason) {
      turn.save(false);
      $done(report(prefix + ' swap=0 ' + reason));
    }
    $httpClient.post(options, (error, response, body) => {
      if (error || !response) return fallback('network-error');
      if (Number(response.status) !== 200) return fallback('http=' + Number(response.status));
      let result;
      try {
        const payload = JSON.parse(body);
        const info = payload && payload.data && payload.data.Component_Play_Playinfo;
        if (!info) return fallback('no-info');
        if (info.oid !== oid || info.object_type !== 'video') return fallback('id-mismatch');
        if (info.is_paid) return fallback('paid');
        const stream = publicStream(info, slots);
        if (!stream) return fallback('no-distinct-mp4');
        for (const slot of slots) slot.obj[slot.key] = stream;
        const cover = updateCover(post.page_info, info.cover_image);
        result = {body: JSON.stringify(data)};
        turn.save(true);
        report(prefix + ' swap=1 cover=' + cover);
      } catch (_) {
        return fallback('invalid-data');
      }
      $done(result);
    });
  }

  function isSample(post) {
    return sample && post && !post.deleted && !post.is_deleted &&
      [post.idstr, post.mid, post.id].some(id => String(id) === sample);
  }

  // 详情请求才轮换。仅保存样本编号、位置、时间和重试状态。
  function nextTurn(count, pictures) {
    const key = 'vvebo_native8_turn';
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
    const label = 'native8 detail item=' + name + ' photos=' + Number(pictures);
    function save(success) {
      if (repeat && !success) return;
      try {
        const current = readTurn();
        if (current && current.time > now && current.time <= Date.now()) return;
        if (!success && current && current.sample === sample && current.index === index &&
          current.time >= now - 1500 && !current.retry) return;
        const state = {sample, count, size, index, time: repeat ? last.time : now, retry: !success && !retry};
        $persistentStore.write(JSON.stringify(state), key);
      } catch (_) { /* 本次仍然可以播放。 */ }
    }
    return {index, label, save};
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

  function showPictures(post, ids, pics) {
    delete post.page_info;
    delete post.mix_media_info;
    delete post.mix_media_ids;
    if (Array.isArray(post.pics)) post.pics = pics;
    if (ids.length) post.pic_ids = ids;
    post.pic_num = Math.max(ids.length, pics.length, asList(post.pic_urls).length, 1);
  }

  function patchDetail(post, data) {
    const videos = mixedVideos(post);
    const codes = [...new Set(asList(post.mix_media_ids).map(shortCode).filter(Boolean))];
    const count = codes.length || videos.length;
    if (count < 2) return report('native8 detail swap=0 no-list');
    const ids = photoIds(post);
    const pics = asList(post.pics).filter(pic => pic.type !== 'video');
    const pictures = !!(ids.length || pics.length || asList(post.pic_urls).length || post.original_pic ||
      post.thumbnail_pic || post.bmiddle_pic);
    const turn = nextTurn(count, pictures);
    if (turn.index === 0) {
      turn.save(true);
      return report(turn.label + ' source=original');
    }
    if (turn.index === count) {
      showPictures(post, ids, pics);
      const body = JSON.stringify(data);
      turn.save(true);
      report(turn.label + ' pics=' + post.pic_num);
      return {body};
    }
    const oid = videoIdAt(post, codes, turn.index);
    let slots = playbackSlots(post.page_info);
    const local = localVideo(videos, codes, turn.index, oid, slots);
    if (local && !post.page_info && local.card.object_type === 'video') {
      post.page_info = local.card;
      slots = playbackSlots(post.page_info);
    }
    if (local && slots.length) {
      for (const slot of slots) slot.obj[slot.key] = local.stream;
      const pic = local.card.page_pic;
      const cover = updateCover(post.page_info, (pic && pic.url) || pic || local.card.cover_image);
      const body = JSON.stringify(data);
      turn.save(true);
      report(turn.label + ' source=local swap=1 cover=' + cover);
      return {body};
    }
    if (oid && slots.length) {
      fetchVideo(data, post, oid, slots, turn);
      return pending;
    }
    turn.save(false);
    return report(turn.label + ' swap=0 main=' + slots.length + ' id=' + Number(!!oid));
  }

  function convert(response) {
    const context = sampleDetail($request.url) ? 'native8 detail swap=0 ' : '';
    if (detailPath.test($request.url) && !context) return {};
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
    if (detailPath.test($request.url)) {
      const root = data.data || {};
      const post = [data, root, data.status, root.status, data.mblog, root.mblog].find(isSample);
      return post ? patchDetail(post, data) : report(context + 'no-post');
    }
    if (Array.isArray(data.statuses)) return {};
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
    return { body: JSON.stringify(result) };
  }

  const pending = {}; // H5 回调负责完成详情响应。
  let result;
  try {
    result = typeof $response === 'undefined' ? rewriteRequest($request.url) : convert($response);
  } catch (_) {
    result = report('native8 conversion-error');
  }
  if (result !== pending) $done(result);
})();
