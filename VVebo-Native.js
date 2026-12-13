// VVebo 原生播放测试 2。接口映射参照 suiyuran/stash 的 fix-vvebo-user-timeline.js。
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

  // 查询范围仅为 sample 对应的微博，移动端查询只提交微博编号。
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
    return typeof value === 'string' &&
      /^https:\/\/(?:[a-z0-9-]+\.)+(?:weibocdn\.com|weibo\.cn|weibo\.com|sinaimg\.cn)\/[^\s\\]+/i.test(value);
  }

  function findStreams(item) {
    if (!item || typeof item !== 'object') return [];
    const sources = [item.media_info, item.urls, item].filter(Boolean);
    const streams = [];
    for (const source of sources) {
      for (const key of fields) if (safeStream(source[key])) streams.push(source[key]);
      for (const entry of asList(source.playback_list)) {
        if (entry.play_info && safeStream(entry.play_info.url)) streams.push(entry.play_info.url);
      }
    }
    return streams;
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
    const url = candidates.flatMap(findStreams)[0];
    const longURL = record && typeof record.long_url === 'string' ? record.long_url : '';
    const kind = !longURL ? 'none' : /(?:1034|2017607)(?::|%3a)\w+/i.test(longURL) ? 'video-id' : 'other';
    return {url, kind, count: pics.length, matched: Number(!!record)};
  }

  function tryDetail(data) {
    const sample = typeof $argument === 'string' ? $argument.trim() : '';
    if (!/^[1-9]\d{7,21}$/.test(sample)) return {};
    const post = postById(data, sample);
    if (!post || post.deleted || post.is_deleted || !post.page_info) return {};
    const codes = codesFor(post);
    if (codes.length < 2) return report('native2 short=' + codes.length + ' swap=0');
    const current = post.page_info;
    const original = findStreams(current);
    const local = selectedVideo(post, codes);
    const summary = 'native2 short=' + codes.length + ' mapped=' + local.matched + ' long=' + local.kind;
    const finish = (reason, changed) => {
      report(summary + ' ' + reason + ' swap=' + Number(changed > 0));
      return changed ? {body: JSON.stringify(data)} : {};
    };
    if (!original.length) return finish('reason=no-original', 0);

    // 仅替换原生卡片的播放地址，保留原封面作为对照。
    function replace(url, source) {
      if (original.some(old => old.split('?')[0] === url.split('?')[0])) {
        return finish(source + ' reason=same-stream', 0);
      }
      let changed = 0;
      for (const obj of [current.media_info, current.urls, current]) {
        if (!obj || typeof obj !== 'object') continue;
        for (const key of fields) {
          if (typeof obj[key] === 'string' && /^https?:\/\//i.test(obj[key])) {
            obj[key] = url;
            changed++;
          }
        }
        for (const entry of asList(obj.playback_list)) {
          if (entry.play_info && safeStream(entry.play_info.url)) {
            entry.play_info.url = url;
            changed++;
          }
        }
      }
      return finish(source + ' fields=' + changed, changed);
    }
    if (local.url) return replace(local.url, 'source=detail');
    if (!allowPublicLookup || typeof $httpClient === 'undefined') return finish('reason=local-only', 0);
    if (!supportsAnonymousLookup()) return finish('reason=surge-version', 0);

    $httpClient.get({
      url: 'https://m.weibo.cn/statuses/show?id=' + sample,
      headers: {Accept: 'application/json'},
      'auto-redirect': false,
      'auto-cookie': false,
      timeout: 3
    }, (error, response, body) => {
      let result;
      try {
        const status = response && Number(response.status);
        if (error || !status) result = finish('public=network', 0);
        else if (status !== 200) result = finish('public=' + status, 0);
        else if (typeof body !== 'string' || body.length > 2000000 || !/^\s*\{/.test(body)) {
          result = finish('public=unexpected', 0);
        } else {
          const json = JSON.parse(body);
          const mobile = postById(json, sample);
          if (!mobile || mobile.deleted || mobile.is_deleted || json.error || Number(json.ok) === 0) {
            result = finish('public=unavailable', 0);
          } else {
            const found = selectedVideo(mobile, codes);
            const source = 'public=200 picsVideo=' + found.count;
            result = found.url ? replace(found.url, source) : finish(source + ' reason=no-second', 0);
          }
        }
      } catch (_) {
        result = finish('public=parse-error', 0);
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
    $done(report('native2 error=conversion swap=0'));
  }
})();
