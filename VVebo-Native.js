// VVebo 原生播放测试 3。接口映射参照 suiyuran/stash 的 fix-vvebo-user-timeline.js。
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

  // 指定微博的详情响应缺少第二段播放地址时，仅使用该视频编号查询公开播放信息。
  const allowPublicLookup = true;
  function supportsAnonymousLookup() {
    if (typeof $environment === 'undefined') return false;
    const version = String($environment['surge-version'] || '').match(/^(\d+)\.(\d+)/);
    if (!version) return false;
    return Number(version[1]) > 5 || (Number(version[1]) === 5 && Number(version[2]) >= 9);
  }

  const fields = ['stream_url_hd', 'stream_url', 'mp4_hd_url', 'mp4_sd_url',
    'mp4_hd_mp4', 'mp4_ld_mp4', 'mp4_720p_mp4', 'mp4_sd_mp4', 'videoSrc', 'video_url'];

  function safeStream(value) {
    if (typeof value !== 'string') return '';
    const url = value.trim().replace(/^\/\//, 'https://');
    return /^https:\/\/(?:[a-z0-9-]+\.)+(?:weibocdn\.com|weibo\.cn|weibo\.com|sinaimg\.cn)\/[^\s\\]+$/i.test(url) ? url : '';
  }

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

  function postById(data, sample) {
    if (!data || typeof data !== 'object') return null;
    const root = data.data || {};
    return [data, root, data.status, root.status, data.mblog, root.mblog].find(item =>
      item && [item.idstr, item.mid, item.id].some(id => String(id) === sample));
  }

  function codesFor(post) {
    return [...new Set(asList(post.mix_media_ids).map(shortCode).filter(Boolean))];
  }

  function selectedVideo(post, codes) {
    const target = codes[1];
    const record = asList(post.url_struct).find(item => shortCode(item) === target);
    const candidates = [];
    function collect(item) {
      if (!item || typeof item !== 'object') return;
      const data = item.data || {};
      candidates.push(item.page_info, data.page_info, item.video_info, item.object, data, item);
    }
    collect(record);
    const mix = post.mix_media_info || {};
    const pics = asList(post.pics).filter(pic => pic.type === 'video');
    const groups = [pics, asList(Array.isArray(mix) ? mix : mix.items).filter(item => item.type === 'video'),
      asList(post.video_list), asList(post.videos)];
    const sameOrder = codesFor(post).join(',') === codes.join(',');
    for (const group of groups) {
      const explicit = group.find(item => shortCode(item) === target);
      if (explicit) collect(explicit);
      else if (sameOrder && group.length === codes.length && !shortCode(group[1])) collect(group[1]);
    }
    const url = candidates.flatMap(playbackSlots).map(slot => safeStream(slot.value)).find(Boolean);
    const fid = record && [record.long_url, record.object_id, record.fid, record.page_id].map(videoId).find(Boolean);
    return {url, fid, matched: Number(!!record)};
  }

  function componentVideo(json, fid) {
    const info = json && json.data && json.data.Component_Play_Playinfo;
    if (!info || typeof info !== 'object') return {reason: 'no-component'};
    const returned = [info.oid, info.object_id, info.fid].map(videoId).find(Boolean);
    if (returned && returned !== fid) return {reason: 'id-mismatch'};
    const variants = info.urls && typeof info.urls === 'object' ? Object.values(info.urls) : [];
    const options = [info.stream_url_hd, info.stream_url, ...variants,
      ...playbackSlots(info).map(slot => slot.value)];
    const url = options.map(safeStream).find(Boolean);
    if (url) return {url};
    const hasURLs = options.some(value => typeof value === 'string' && /^(?:https?:)?\/\//i.test(value));
    return {reason: hasURLs ? 'filtered-url' : 'no-stream'};
  }

  function tryDetail(data) {
    const sample = typeof $argument === 'string' ? $argument.trim() : '';
    if (!/^[1-9]\d{7,21}$/.test(sample)) return {};
    const post = postById(data, sample);
    if (!post || post.deleted || post.is_deleted || !post.page_info) return {};
    const codes = codesFor(post);
    if (codes.length < 2) return report('native3 short=' + codes.length + ' swap=0');
    const current = post.page_info;
    const original = playbackSlots(current);
    const local = selectedVideo(post, codes);
    const http = original.filter(slot => /^http:\/\//i.test(slot.value)).length;
    const summary = 'native3 short=' + codes.length + ' main=' + original.length + ' http=' + http +
      ' mapped=' + local.matched + ' id2=' + Number(!!local.fid);
    const finish = (reason, changed) => {
      report(summary + ' ' + reason + ' swap=' + Number(changed > 0));
      return changed ? {body: JSON.stringify(data)} : {};
    };
    if (!original.length) return finish('reason=no-slots', 0);
    const first = asList(post.url_struct).find(item => shortCode(item) === codes[0]);
    const firstIds = [current.object_id, current.fid, current.page_id, first && first.long_url].map(videoId);
    if (local.fid && firstIds.includes(local.fid)) return finish('reason=same-id', 0);

    // 仅替换原生卡片的播放地址，保留原封面作为对照。
    function replace(url, source) {
      const resource = value => value.replace(/^https?:/i, '').split(/[?#]/)[0];
      if (original.some(slot => resource(slot.value) === resource(url))) {
        return finish(source + ' reason=same-stream', 0);
      }
      for (const slot of original) slot.obj[slot.key] = url;
      return finish(source + ' fields=' + original.length, original.length);
    }
    if (local.url) return replace(local.url, 'source=detail');
    if (!local.fid) return finish('reason=no-id', 0);
    if (!allowPublicLookup || typeof $httpClient === 'undefined') return finish('reason=local-only', 0);
    if (!supportsAnonymousLookup()) return finish('reason=surge-version', 0);

    const payload = {Component_Play_Playinfo: {oid: local.fid}};
    $httpClient.post({
      url: 'https://weibo.com/tv/api/component?page=' + encodeURIComponent('/tv/show/' + local.fid),
      headers: {Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded'},
      body: 'data=' + encodeURIComponent(JSON.stringify(payload)),
      'auto-redirect': false,
      'auto-cookie': false,
      timeout: 3
    }, (error, response, body) => {
      let result;
      try {
        const status = response && Number(response.status);
        if (status && status !== 200) result = finish('tv=' + status, 0);
        else if (error || !status) result = finish('tv=network', 0);
        else if (typeof body !== 'string' || body.length > 2000000 || !/^\s*\{/.test(body)) {
          result = finish('tv=unexpected', 0);
        } else {
          const found = componentVideo(JSON.parse(body), local.fid);
          result = found.url ? replace(found.url, 'tv=200') : finish('tv=200 reason=' + found.reason, 0);
        }
      } catch (_) {
        result = finish('tv=parse-error', 0);
      }
      $done(result);
    });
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
      return tryDetail(data);
    }
    if (Array.isArray(data.statuses)) {
      if (verbose || !data.statuses.length) report('native=' + data.statuses.length);
      return {};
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
    const result = { statuses, total_number: 100 };
    if (cursor != null) result.since_id = cursor;
    return { body: JSON.stringify(result) };
  }

  try {
    const result = typeof $response === 'undefined' ? rewriteRequest($request.url) : convert($response);
    if (result !== undefined) $done(result);
  } catch (_) {
    $done(report('native3 error=conversion swap=0'));
  }
})();
