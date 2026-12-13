// VVebo 时间线与混合媒体测试版。接口映射参照 suiyuran/stash 的 fix-vvebo-user-timeline.js。
// 单条微博诊断只输出媒体类型、数量和处理结果。
(function () {
  const accountKey = 'vvebo_local_self_uid';
  const verbose = false; // 排查主页和翻页问题时可改为 true。
  const sample = typeof $argument === 'string' && /^\d{8,22}$/.test($argument) ? $argument : '';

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

  function mediaItems(post) {
    const mix = post.mix_media_info;
    if (Array.isArray(mix)) return mix;
    return mix && Array.isArray(mix.items) ? mix.items : [];
  }

  function pictureCount(post) {
    return Math.max(Array.isArray(post.pic_ids) ? post.pic_ids.length : 0,
      Array.isArray(post.pics) ? post.pics.length : 0,
      post.pic_infos ? Object.keys(post.pic_infos).length : 0,
      Number(post.pic_num) || 0);
  }

  function hasVideoCard(post) {
    const page = post.page_info || {};
    return page.type === 'video' || page.object_type === 'video' || !!page.media_info;
  }

  function diagnose(post, footer, added, structureCount, originalKeys) {
    const path = $request.url.split('?')[0];
    const source = path.endsWith('/profile/statuses/tab') ? 'profile' :
      /\/statuses\/show(?:\.json)?$/.test(path) ? 'detail' : 'feed';
    const order = mediaItems(post).map(item => {
      if (item && item.type === 'pic') return 'P';
      if (item && item.type === 'video') return 'V';
      return '?';
    });
    const links = (footer.match(/https:\/\/weibo\.com\/tv\/show\//g) || []).length;
    report('sample ' + source + ' mix=' + (order.join('') || '-') +
      ' pics=' + pictureCount(post) + ' videoCard=' + Number(hasVideoCard(post)) +
      ' links=' + links + ' updated=' + Number(added) + ' struct=' + structureCount);
    const lists = extraLists(post).map(([name, list]) => name + '=' + list.length);
    const mediaKeys = originalKeys.filter(key =>
      /^(mix_media_ids|mix_media_info|mix_media|media_info|video_info|video_ids|video_list|videos|media_list|pic_video|pic_video_info|url_struct|page_info|video_page_info|attachments|mix_media_detail|media_attachments)$/.test(key));
    report('sample2 ' + source + ' fields=' + (mediaKeys.join(',') || '-') +
      ' lists=' + (lists.join(',') || '-'));
  }

  function extraLists(post) {
    const page = post.page_info || {};
    const mix = post.mix_media_info || {};
    return [
      ['mix_media_ids', post.mix_media_ids], ['video_ids', post.video_ids],
      ['video_list', post.video_list], ['videos', post.videos],
      ['media_list', post.media_list], ['mix_media', post.mix_media],
      ['mix.list', mix.list], ['mix.videos', mix.videos],
      ['page.videos', page.videos], ['page.video_list', page.video_list],
      ['page.media.video_list', page.media_info && page.media_info.video_list]
    ].filter(([, list]) => Array.isArray(list) && list.length);
  }

  // 只为样本的正文网址尝试补齐链接描述，直接使用同一微博站内地址。
  function addLinkMetadata(post, footer) {
    if (post.url_struct != null && !Array.isArray(post.url_struct)) return 0;
    const records = post.url_struct || [];
    let count = 0;
    for (const line of footer.trim().split('\n')) {
      const [title, url] = line.split('  ');
      if (!url || records.some(item => item && item.short_url === url)) continue;
      records.push({ short_url: url, long_url: url, url_title: title, url_type: 0 });
      count++;
    }
    if (count) post.url_struct = records;
    return count;
  }

  // 只拼接微博站内的公开页面地址。视频地址使用混合列表中各自的 object_id。
  function mediaFooter(post, isSample) {
    const items = mediaItems(post);
    const videos = items.filter(item => item && item.type === 'video');
    const pictures = items.some(item => item && item.type === 'pic') || pictureCount(post) > 0;
    if (!videos.length && hasVideoCard(post)) {
      videos.push({ data: post.page_info });
    }
    if (isSample) {
      for (const [name, list] of extraLists(post)) {
        for (const item of list) {
          if (!item || item.type === 'pic') continue;
          const candidate = typeof item === 'string' ? { object_id: item } : item;
          if (name.includes('video') || candidate.type === 'video' || candidate.media_info ||
              /^1034:/.test(candidate.object_id || candidate.id || '')) videos.push(candidate);
        }
      }
    }
    if (!isSample && (!videos.length || (!pictures && videos.length < 2))) return '';

    const links = [];
    const seen = new Set();
    videos.forEach((video, index) => {
      const info = video.data || video;
      const media = info.media_info || {};
      const fid = [info.object_id, info.fid, video.object_id, video.id, info.page_id, media.object_id, media.fid]
        .find(value => typeof value === 'string' && /^\d{1,8}:(?:\d{16,24}|[a-f0-9]{32})$/i.test(value));
      if (!fid || seen.has(fid)) return;
      seen.add(fid);
      links.push('视频 ' + (isSample ? seen.size : index + 1) + '  https://weibo.com/tv/show/' + fid);
    });
    const id = [post.idstr, post.mid, post.id].find(value =>
      (typeof value === 'string' || Number.isSafeInteger(value)) && /^\d{8,22}$/.test(String(value)));
    if (id) links.push('查看完整微博  https://m.weibo.cn/detail/' + id);
    if (!links.length) return '';
    return '\n\n' + links.join('\n');
  }

  function addMedia(posts) {
    let changed = 0;
    for (const entry of posts) {
      if (!entry || typeof entry !== 'object') continue;
      const status = entry.mblog || entry;
      for (const post of [status, status.retweeted_status]) {
        if (!post || post.deleted || post.is_deleted) continue;
        const isSample = sample && [post.idstr, post.mid, post.id].some(id => String(id) === sample);
        const footer = mediaFooter(post, isSample);
        let added = false;
        if (footer) {
          for (const key of ['text', 'text_raw']) {
            if (typeof post[key] === 'string' && !post[key].includes(footer)) {
              post[key] += footer;
              added = true;
            }
          }
        }
        if (isSample) {
          const originalKeys = Object.keys(post);
          const count = added ? addLinkMetadata(post, footer) : 0;
          diagnose(post, footer, added, count, originalKeys);
        }
        if (added) changed++;
      }
    }
    if (sample || verbose) report('media posts=' + posts.length + ' updated=' + changed);
    return changed;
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
    const profile = /^https:\/\/api\.weibo\.cn\/2\/profile\/statuses\/tab\?/.test($request.url);
    if (!profile || Array.isArray(data.statuses)) {
      const root = data.data && typeof data.data === 'object' && !data.statuses && !data.id ? data.data : data;
      const single = root.status && typeof root.status === 'object' ? root.status : root;
      const list = Array.isArray(root) ? root : root.statuses || root.items || [single];
      if (!Array.isArray(list) || !addMedia(list)) return {};
      return { body: JSON.stringify(data) };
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
    addMedia(statuses);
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
