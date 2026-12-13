// VVebo 原生第二段视频测试版。接口映射参照 suiyuran/stash 的 fix-vvebo-user-timeline.js。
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

  function objectId(item) {
    if (!item) return '';
    const media = item.media_info || {};
    return [item.object_id, item.fid, item.page_id, media.object_id, media.fid, item.id]
      .find(value => typeof value === 'string' && /^\d{1,8}:[a-z0-9]{12,40}$/i.test(value)) || '';
  }

  function streams(card) {
    if (!card) return [];
    const media = card.media_info || {};
    const urls = card.urls || {};
    return [media.stream_url, media.stream_url_hd, media.mp4_hd_url, media.mp4_sd_url,
      urls.mp4_hd_mp4, urls.mp4_ld_mp4, card.videoSrc, card.stream_url]
      .filter(url => typeof url === 'string' && /^https?:\/\//i.test(url));
  }

  function tryDetail(data) {
    const sample = typeof $argument === 'string' ? $argument.trim() : '';
    if (!/^[1-9]\d{7,21}$/.test(sample)) return {};
    const root = data.data || {};
    const post = [data, root, data.status, root.status, data.mblog, root.mblog].find(item =>
      item && [item.idstr, item.mid, item.id].some(id => String(id) === sample));
    if (!post || post.deleted || post.is_deleted) return {};

    // 第二段视频按短链顺序定位。混合列表的第二项可能是一张图片。
    const codes = [...new Set(asList(post.mix_media_ids).map(shortCode).filter(Boolean))];
    const target = codes[1];
    const records = asList(post.url_struct);
    const match = target && records.find(item => shortCode(item) === target);
    const current = post.page_info;
    const mix = post.mix_media_info || {};
    const mixed = asList(Array.isArray(mix) ? mix : mix.items).filter(item => item.type === 'video');
    const videos = asList(post.pics).filter(pic => pic.type === 'video');
    const candidates = [];
    if (match) candidates.push(match.page_info, match.data, match);
    for (const group of [mixed, videos, asList(post.video_list), asList(post.videos)]) {
      const entry = group.find(item => target && shortCode(item) === target) ||
        (group.length === codes.length && group.length > 1 && !shortCode(group[1]) && group[1]);
      if (entry) candidates.push(entry.page_info, entry.data && entry.data.page_info, entry.data, entry);
    }
    const options = candidates.filter(item => item && typeof item === 'object');
    const originalId = objectId(current);
    const originalURLs = streams(current).map(url => url.split('?')[0]);
    const replacement = options.find(card => {
      const id = objectId(card);
      if (!id || id === originalId || (objectId(match) && id !== objectId(match))) return false;
      if (!card.media_info || !(card.type === 'video' || card.object_type === 'video')) return false;
      const urls = streams(card);
      return urls.length > 0 && urls.every(url => !originalURLs.includes(url.split('?')[0]));
    });
    const canSwap = !!(target && current && replacement && (originalId || originalURLs.length));
    const fields = [
      'short=' + codes.length, 'main=' + streams(current).length,
      'mapped=' + Number(!!match), 'id2=' + Number(options.some(objectId)),
      'stream2=' + Number(options.some(item => streams(item).length > 0)),
      'picsVideo=' + videos.length, 'mixVideo=' + mixed.length,
      'cards=' + records.filter(item => item.page_info || item.media_info).length,
      'swap=' + Number(canSwap)
    ];
    report('native1 ' + fields.join(' '));
    if (!canSwap) return {};
    post.page_info = replacement;
    return {body: JSON.stringify(data)};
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

  let result;
  try {
    result = typeof $response === 'undefined' ? rewriteRequest($request.url) : convert($response);
  } catch (_) {
    result = report('conversion-error');
  }
  $done(result);
})();
