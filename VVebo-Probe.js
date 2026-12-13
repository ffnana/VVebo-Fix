// VVebo 原生播放测试 native7。接口映射参照 suiyuran/stash 的 fix-vvebo-user-timeline.js。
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

  // 地址全文只在内存里比较。日志只输出预设字段名和分类结果。
  function addressKey(url) {
    return url.trim().replace(/^https?:/i, '').split('#')[0];
  }

  const publicNames = new Set(fields.concat([
    'url_struct', 'url_objects', 'long_url', 'object', 'data', 'urls', 'stream',
    'stream_url', 'media_info', 'play_info', 'playback_list', 'video_info', 'video',
    'video_list', 'videos', 'pic_infos', 'pics', 'mix_media_info', 'mix_media_ids',
    'items', 'url', 'hd_url', 'mp4_url', 'mp4_1080p_mp4', 'page_info', 'user',
    'cover', 'thumbnail_pic', 'original_pic', 'bmiddle_pic', 'annotations', 'pic_ids',
    'pic_video', 'pic_video_info', 'live_photo', 'live_photo_info', 'video_hd',
    'media', 'media_list', 'video_play_info', 'pic_video_url', 'pic_video_code'
  ]));

  function locationName(key) {
    if (publicNames.has(key)) return key;
    return /^\d+$/.test(key) ? '[]' : '*';
  }

  function mixedVideos(post) {
    const mix = post.mix_media_info || {};
    const items = asList(Array.isArray(mix) ? mix : mix.items);
    const videos = items.filter(item => item.type === 'video');
    return videos.length ? videos : asList(post.pics).filter(item => item.type === 'video');
  }

  function secondEntry(videos, codes, expectedId) {
    const matches = videos.filter(item => {
      const code = shortCode(item) || shortCode(item.data);
      const id = identity(item) || identity(item.data);
      return (codes[1] && code === codes[1]) || (expectedId && id === expectedId);
    });
    if (matches.length) return matches.length === 1 ? matches[0] : null;
    if (codes.length && codes.length !== videos.length) return null;
    // 无编号时，只使用与短链顺序一致的完整列表。
    if (codes.length && videos.some((item, index) => {
      const code = shortCode(item) || shortCode(item.data);
      return code && code !== codes[index];
    })) return null;
    return videos[1];
  }

  function findSecond(post, codes, slots, videos) {
    const records = asList(post.url_struct);
    const first = records.find(item => shortCode(item) === codes[0]);
    const second = records.find(item => shortCode(item) === codes[1]);
    const entry = secondEntry(videos, codes, identity(second));
    const target = identity(second) || identity(entry) || identity(entry && entry.data);
    const main = post.page_info || {};
    const mainIds = [identity(first), identity(main), identity(main.media_info)].filter(Boolean);
    const code1 = codes[0] || '';
    const code2 = codes[1] || '';
    const firstURLs = new Set(slots.map(slot => addressKey(slot.value)));
    const firstPaths = new Set([...firstURLs].map(url => url.split('?')[0]));
    const groups = new Map();
    const seen = new Set();
    let selected = '';

    function classify(node, inherited) {
      const code = shortCode(node) || shortCode(node.url);
      const id = identity(node);
      if (inherited === 'other' || inherited === 'first') return inherited;
      if ((code && code === code1) || (id && mainIds.includes(id))) return 'first';
      if ((code && code2 && code !== code2) || (id && target && id !== target)) return 'other';
      if ((code && code === code2) || (id && id === target)) return 'second';
      return inherited;
    }

    function candidate(value, relation, path) {
      const url = streamURL(value);
      if (!url) return;
      const key = addressKey(url);
      const samePath = firstPaths.has(key.split('?')[0]);
      const kind = firstURLs.has(key) ? 'repeat' : samePath ? 'query' : 'distinct';
      const field = path[path.length - 1];
      const playable = /\.(mp4|m4v|m3u8)(?:[?#]|$)/i.test(url) || fields.includes(field) ||
        ['hd_url', 'mp4_url', 'mp4_1080p_mp4'].includes(field);
      const label = kind + '/' + relation + '/' + (playable ? 'video' : 'other') + '/' + path.join('.');
      groups.set(label, (groups.get(label) || 0) + 1);
      seen.add(key);
      if (selected || !playable || relation !== 'second' || kind === 'repeat') return;
      // 同路径的查询参数可能只表示格式或时效，必须有独立编号佐证。
      if (samePath && !(target && videoId(url) === target)) return;
      selected = url;
    }

    function visit(node, path, inherited) {
      if (!node || typeof node !== 'object' || path.length > 9) return;
      if (['pic', 'image', 'photo'].includes(node.type)) return;
      const relation = path.length ? classify(node, inherited) : 'unknown';
      for (const [key, value] of Object.entries(node)) {
        if (['retweeted_status', 'user', 'pic_infos', 'cover', 'page_pic', 'thumbnail_pic', 'original_pic', 'bmiddle_pic'].includes(key)) continue;
        if (!path.length && key === 'page_info') continue;
        const nextPath = path.concat(locationName(key));
        let linked = relation;
        if (path.length && (videoId(key) || shortCode(key) || key === codes[1])) {
          linked = classify({id: key, short_url: key === codes[1] ? 'https://t.cn/' + key : key}, relation);
        }
        if (typeof value === 'string') {
          if (path.length && !path.includes('user')) linked = classify({url: value}, linked);
          candidate(value, linked, nextPath);
        } else if (value && typeof value === 'object') {
          visit(value, nextPath, linked);
        }
      }
    }
    // 优先检查选中的混排条目。短链或编号冲突时保留原视频。
    if (entry && (!target || !mainIds.includes(target))) visit(entry, ['mixed'], 'second');
    if (!selected) visit(post, [], 'unknown');
    const compact = [...groups.keys()].slice(0, 4).join(',') || 'none';
    return {url: selected, total: seen.size, compact, id2: Number(!!target), entry};
  }

  function secondId(post, codes) {
    if (!codes[1]) return '';
    const records = asList(post.url_struct);
    const ids = new Set(records.filter(item => shortCode(item) === codes[1]).map(identity).filter(Boolean));
    if (ids.size !== 1) return '';
    const oid = [...ids][0];
    const main = post.page_info;
    if (identity(main) === oid || identity(main.media_info) === oid) return '';
    if (records.some(item => shortCode(item) === codes[0] && identity(item) === oid)) return '';
    return oid;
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
  function fetchSecond(data, post, oid, slots) {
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
    const prefix = 'native7 detail source=h5 main=' + slots.length;
    function fallback(reason) {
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

  function patchPost(post, detailData) {
    if (!isSample(post)) return false;
    const videos = mixedVideos(post);
    const codes = [...new Set(asList(post.mix_media_ids).map(shortCode).filter(Boolean))];
    let slots = playbackSlots(post.page_info);
    const source = detailData ? 'detail' : 'profile';
    const prefix = 'native7 ' + source + ' videos=' + videos.length +
      ' main=' + slots.length + ' short=' + codes.length;
    if (codes.length < 2 && videos.length < 2) {
      report(prefix + ' swap=0');
      return false;
    }
    const match = findSecond(post, codes, slots, videos);
    // 部分混排响应只在视频条目内提供完整的视频卡片。
    if (match.url && !post.page_info && match.entry) {
      const data = match.entry.data || match.entry;
      const card = data.page_info || data;
      const nested = playbackSlots(card);
      if (card.object_type === 'video' && nested.some(slot => streamURL(slot.value) === match.url)) {
        post.page_info = card;
        slots = nested;
      }
    }
    const swap = !!match.url && slots.length > 0;
    if (!swap && detailData && slots.length && sampleDetail($request.url)) {
      const oid = secondId(post, codes);
      if (oid) {
        fetchSecond(detailData, post, oid, slots);
        return pending;
      }
    }
    if (swap) for (const slot of slots) slot.obj[slot.key] = match.url;
    report(prefix + ' id2=' + match.id2 + ' extra=' + match.total + ' swap=' +
      Number(swap) + ' match=' + match.compact);
    return swap;
  }

  function convert(response) {
    const context = sampleDetail($request.url) ? 'native7 detail swap=0 ' : '';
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
      if (!post) return context ? report(context + 'no-post') : {};
      const changed = patchPost(post, data);
      if (changed === pending) return pending;
      return changed ? {body: JSON.stringify(data)} : {};
    }
    if (Array.isArray(data.statuses)) {
      let changed = false;
      for (const post of data.statuses) if (patchPost(post)) changed = true;
      return changed ? {body: JSON.stringify(data)} : {};
    }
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
    for (const post of statuses) patchPost(post);
    const result = { statuses, total_number: 100 };
    if (cursor != null) result.since_id = cursor;
    return { body: JSON.stringify(result) };
  }

  const pending = {}; // H5 回调负责完成详情响应。
  let result;
  try {
    result = typeof $response === 'undefined' ? rewriteRequest($request.url) : convert($response);
  } catch (_) {
    result = report('native7 conversion-error');
  }
  if (result !== pending) $done(result);
})();
