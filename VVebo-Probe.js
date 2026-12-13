// VVebo 原生播放来源诊断 3。接口映射参照 suiyuran/stash 的 fix-vvebo-user-timeline.js。
// 诊断仅输出固定标记、条数、HTTP 状态和数字错误码。
(function () {
  const accountKey = 'vvebo_local_self_uid';
  const verbose = false; // 排查主页和翻页问题时可改为 true。

  function report(message) {
    console.log('[VVebo] ' + message);
    return {};
  }

  function rewriteRequest(url) {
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
  const clipPath = /^https:\/\/api\.weibo\.cn\/__vvebo_probe__\/(profile|detail)\.mp4(?:\?|$)/;

  // 只匹配本次响应里的第二段。关联依据为原始短链或同一段的视频编号。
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
    'cover', 'thumbnail_pic', 'original_pic', 'bmiddle_pic', 'annotations', 'pic_ids'
  ]));

  function locationName(key) {
    if (publicNames.has(key)) return key;
    return /^\d+$/.test(key) ? '[]' : '*';
  }

  function findSecond(post, codes, slots) {
    const records = asList(post.url_struct);
    const first = records.find(item => shortCode(item) === codes[0]);
    const second = records.find(item => shortCode(item) === codes[1]);
    const target = identity(second);
    const mainIds = [identity(first), identity(post.page_info), identity(post.page_info.media_info)].filter(Boolean);
    const firstURLs = new Set(slots.map(slot => addressKey(slot.value)));
    const firstPaths = new Set([...firstURLs].map(url => url.split('?')[0]));
    const groups = new Map();
    const seen = new Set();
    let selected = '';

    function classify(node, inherited) {
      const code = shortCode(node) || shortCode(node.url);
      const id = identity(node);
      if (inherited === 'other' || inherited === 'first') return inherited;
      if (code === codes[0] || (id && mainIds.includes(id))) return 'first';
      if ((code && code !== codes[1]) || (id && target && id !== target)) return 'other';
      if (code === codes[1] || (id && id === target)) return 'second';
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
      const label = kind + '/' + relation + '/' + path.join('.');
      groups.set(label, (groups.get(label) || 0) + 1);
      seen.add(key);
      if (selected || !playable || relation !== 'second' || kind === 'repeat') return;
      // 同路径的查询参数可能只表示格式或时效，必须有独立编号佐证。
      if (samePath && !(target && videoId(url) === target)) return;
      selected = url;
    }

    function visit(node, path, inherited) {
      if (!node || typeof node !== 'object' || path.length > 9) return;
      const relation = path.length ? classify(node, inherited) : 'unknown';
      for (const [key, value] of Object.entries(node)) {
        if (key === 'retweeted_status' || (!path.length && key === 'page_info')) continue;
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
    visit(post, [], 'unknown');
    const compact = [...groups.keys()].slice(0, 4).join(',') || 'none';
    return {url: selected, total: seen.size, compact, id2: Number(!!target)};
  }

  function patchPost(post, source) {
    if (!sample || !post || !post.page_info || post.deleted || post.is_deleted) return false;
    if (![post.idstr, post.mid, post.id].some(id => String(id) === sample)) return false;
    const slots = playbackSlots(post.page_info);
    const codes = [...new Set(asList(post.mix_media_ids).map(shortCode).filter(Boolean))];
    const prefix = 'native5 ' + source + ' main=' + slots.length + ' short=' + codes.length;
    if (!slots.length || codes.length < 2) {
      report(prefix + ' swap=0');
      return false;
    }
    const match = findSecond(post, codes, slots);
    if (match.url) for (const slot of slots) slot.obj[slot.key] = match.url;
    report(prefix + ' id2=' + match.id2 + ' extra=' + match.total + ' swap=' +
      Number(!!match.url) + ' match=' + match.compact);
    return !!match.url;
  }

  function convert(response) {
    if (response.status && response.status !== 200) return report('http=' + Number(response.status));
    let data;
    try {
      data = JSON.parse(response.body);
    } catch (_) {
      return report('invalid-json');
    }
    if (!data || typeof data !== 'object') return report('invalid-data');
    if (data.error || Number(data.error_code) || Number(data.ok) === 0) {
      const code = String(data.error_code || '');
      return report('api-error=' + (/^\d{1,10}$/.test(code) ? code : 'unknown'));
    }
    if (/^https:\/\/api\.weibo\.cn\/2\/statuses\/show(?:\.json)?(?:\?|$)/.test($request.url)) {
      const root = data.data || {};
      const matched = [data, root, data.status, root.status, data.mblog, root.mblog]
        .some(post => patchPost(post, 'detail'));
      return matched ? {body: JSON.stringify(data)} : {};
    }
    if (Array.isArray(data.statuses)) {
      let changed = false;
      for (const post of data.statuses) if (patchPost(post, 'profile')) changed = true;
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
    for (const post of statuses) patchPost(post, 'profile');
    const result = { statuses, total_number: 100 };
    if (cursor != null) result.since_id = cursor;
    return { body: JSON.stringify(result) };
  }

  let result;
  const clipRequest = clipPath.exec($request.url);
  try {
    if (clipRequest) result = {response: {status: 410}};
    else result = typeof $response === 'undefined' ? rewriteRequest($request.url) : convert($response);
  } catch (_) {
    report('native5 conversion-error');
    result = clipRequest ? {response: {status: 500}} : {};
  }
  $done(result);
})();
