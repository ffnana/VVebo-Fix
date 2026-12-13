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

  // 沿用第三版的样本缓存，增加图片地址和媒体顺序。只在用户点选时打开链接。
  const cacheKey = 'vvebo_media_sample_v3';
  const listPath = /^https:\/\/api\.weibo\.cn\/__vvebo_media__\/list\/?(?:\?|$)/;
  const shortPattern = /^https?:\/\/t\.cn\/([a-z0-9]{4,24})\/?$/i;
  const fidPattern = /^(?:1034|2017607):(?:\d{16,24}|[a-f0-9]{32})$/i;

  function shortCode(value) {
    const match = typeof value === 'string' && value.trim().match(shortPattern);
    return match ? match[1] : '';
  }

  function videoId(value) {
    if (typeof value !== 'string') return '';
    const raw = value.replace(/%3A/ig, ':').replace(/^https?:\/\/weibo\.com\/tv\/show\//i, '');
    return fidPattern.test(raw) ? raw : '';
  }

  function identify(item) {
    if (typeof item === 'string') return {code: shortCode(item), fid: videoId(item)};
    if (!item || typeof item !== 'object' || item.type === 'pic') return {};
    const data = item.data || item;
    const media = data.media_info || {};
    const values = [item.id, item.short_url, item.url_short, item.object_id, data.object_id,
      data.fid, data.id, data.page_id, data.short_url, data.url_short, media.object_id, media.fid];
    return {code: values.map(shortCode).find(Boolean), fid: values.map(videoId).find(Boolean)};
  }

  function inspect(post) {
    const ids = Array.isArray(post.mix_media_ids) ? post.mix_media_ids : [];
    const pics = new Set(Array.isArray(post.pic_ids) ? post.pic_ids : []);
    const records = Array.isArray(post.url_struct) ? post.url_struct.filter(Boolean) : [];
    const mix = post.mix_media_info || {};
    const types = [];
    const entries = [];
    const seen = new Set();
    function add(item) {
      const {code, fid} = identify(item);
      if (!code && !fid) return false;
      const value = code || fid;
      if (!seen.has(value) && entries.length < 30) {
        seen.add(value);
        entries.push(value);
      }
      return true;
    }
    for (const item of ids) {
      if (pics.has(item) || (item && item.type === 'pic')) types.push('P');
      else if (add(item)) types.push(identify(item).code ? 'T' : 'V');
      else if (typeof item === 'string') types.push(/^\d+$/.test(item) ? 'N' : 'S');
      else types.push('O');
    }
    // 每次采用最完整的单一来源，避免同一个视频的短链和编号重复出现。
    const sources = [Array.isArray(mix) ? mix : mix.items, post.video_list, post.video_ids,
      post.videos, post.media_list, mix.list, mix.videos, post.page_info && post.page_info.video_list];
    for (const list of sources) {
      if (!Array.isArray(list) || list.length <= entries.length) continue;
      const other = new Set();
      for (const item of list) {
        const {code, fid} = identify(item);
        if (code || fid) other.add(code || fid);
      }
      if (other.size > entries.length) entries.splice(0, entries.length, ...Array.from(other).slice(0, 30));
    }
    if (!entries.length) add(post.page_info);
    return {entries, types: types.join('') || '-', records};
  }

  function imageURL(value) {
    if (typeof value !== 'string') return '';
    const clean = value.split(/[?#]/)[0].replace(/^(?:http:)?\/\//i, 'https://');
    return /^https:\/\/(?:[a-z0-9-]+\.)+sinaimg\.(?:cn|com)\/(?:[\w-]+\/){1,5}[\w-]+\.(?:jpg|jpeg|gif|webp|png|avif|heic)$/i.test(clean) ? clean : '';
  }

  function pictureURL(info) {
    if (!info || info.type === 'video') return '';
    const options = [info.largest, info.original, info.large, info.original_pic,
      info.mw2000, info.bmiddle, info.bmiddle_pic, info.url, info.thumbnail_pic, info];
    for (const option of options) {
      const url = imageURL(option && (option.url || option));
      if (url) return url;
    }
    return '';
  }

  function picturesFor(post, types) {
    const infos = post.pic_infos && typeof post.pic_infos === 'object' ? post.pic_infos : {};
    const pics = Array.isArray(post.pics) ? post.pics.filter(p => p && p.type !== 'video') : [];
    const ids = Array.isArray(post.pic_ids) ? post.pic_ids.slice() : [];
    const order = Array.isArray(post.mix_media_ids) ? post.mix_media_ids : [];
    const picId = /^[a-z0-9_-]{18,48}$/i;
    const known = new Set(ids.concat(Object.keys(infos)));
    for (const item of order) {
      if (typeof item !== 'string' || !picId.test(item)) continue;
      if (known.has(item) || (Number(post.pic_num) === 1 && !ids.length && types.split('S').length === 2)) {
        if (!ids.includes(item)) ids.push(item);
      }
    }
    for (const id of Object.keys(infos)) if (!ids.includes(id)) ids.push(id);
    const fallback = pictureURL({original_pic: post.original_pic, bmiddle_pic: post.bmiddle_pic,
      thumbnail_pic: post.thumbnail_pic});
    const count = Math.min(30, Math.max(ids.length, pics.length, fallback ? 1 : 0));
    const urls = [];
    for (let i = 0; i < count; i++) {
      const id = ids[i];
      const pic = (id && pics.find(p => p.pid === id || p.pic_id === id)) || pics[i];
      let url = pictureURL(infos[id]) || pictureURL(pic) || (i === 0 && fallback);
      if (!url && typeof id === 'string' && picId.test(id)) url = 'https://wx1.sinaimg.cn/large/' + id + '.jpg';
      if (url && !urls.includes(url)) urls.push(url);
    }
    return urls;
  }

  function readList() {
    const empty = {post: sample, entries: [], pictures: [], order: ''};
    if (!sample) return empty;
    try {
      const data = JSON.parse($persistentStore.read(cacheKey) || 'null');
      if (!data || data.post !== sample) return empty;
      if (Array.isArray(data.entries)) empty.entries = data.entries.filter(value => typeof value === 'string' &&
        (/^[a-z0-9]{4,24}$/i.test(value) || fidPattern.test(value))).slice(0, 30);
      if (Array.isArray(data.pictures)) empty.pictures = data.pictures.map(imageURL).filter(Boolean).slice(0, 30);
      if (typeof data.order === 'string' && /^[PTVSNO]{1,60}$/.test(data.order)) empty.order = data.order;
    } catch (_) { /* 下次收到样本时重建选集。 */ }
    return empty;
  }

  function updateList(entries, pictures, types) {
    const saved = readList();
    const previous = JSON.stringify(saved);
    if (entries.length >= saved.entries.length) saved.entries = entries;
    if (pictures.length >= saved.pictures.length) saved.pictures = pictures;
    if (types !== '-' && types.length >= saved.order.length) saved.order = types.slice(0, 60);
    const next = JSON.stringify(saved);
    if (previous !== next && !$persistentStore.write(next, cacheKey)) report('sample4 cache-write-failed');
    return saved;
  }

  function listResponse() {
    const {entries, pictures, order} = readList();
    const buttons = [];
    let video = 0;
    let image = 0;
    function addVideo() {
      if (video >= entries.length) return;
      const code = entries[video++];
      const url = fidPattern.test(code) ? 'https://weibo.com/tv/show/' + code : 'https://t.cn/' + code;
      buttons.push(`<a href="${url}" rel="noreferrer">视频 ${video}<span>›</span></a>`);
    }
    function addImage() {
      if (image >= pictures.length) return;
      const url = pictures[image++];
      buttons.push(`<a class="photo" href="${url}" rel="noreferrer">图片 ${image}<span>›</span></a>`);
    }
    // S 是尚未分类的字符串。只有图片数量和剩余位置吻合时才把它当作图片位置。
    const fit = order.replace(/[^PS]/g, '').length === pictures.length;
    for (const kind of order) {
      if (kind === 'T' || kind === 'V') addVideo();
      if (kind === 'P' || (kind === 'S' && fit)) addImage();
    }
    while (video < entries.length) addVideo();
    while (image < pictures.length) addImage();
    const summary = buttons.length ? `${video} 个视频 · ${image} 张图片` :
      sample ? '在 VVebo 刷新这条微博后重新载入。' : '请在模块参数 sample 中填写微博编号。';
    const body = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>VVebo 图视频选集</title>
      <style>
        :root{color-scheme:light dark}body{font:17px -apple-system,system-ui,sans-serif;max-width:32rem;margin:6vh auto;padding:0 6vw}
        h1{font-size:28px;margin:0}p{line-height:1.6;opacity:.74;margin:6px 0 20px}
        a{display:flex;justify-content:space-between;padding:17px 16px;margin:10px 0;background:rgba(120,135,160,.12);border-radius:14px;color:inherit;text-decoration:none}
        .photo{background:rgba(36,174,140,.14)}span{color:#3986e4;font-weight:bold}a:active{background:rgba(90,140,200,.28)}
      </style><main><h1>图片与视频</h1><p>${summary}</p>${buttons.join('')}
      ${sample ? `<a rel="noreferrer" href="https://m.weibo.cn/detail/${sample}">查看完整微博<span>↗</span></a>` : ''}</main></html>`;
    return {response: {status: 200, headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer'
    }, body}};
  }

  function applySample(post) {
    const {entries, types, records} = inspect(post);
    const pictures = picturesFor(post, types);
    const best = updateList(entries, pictures, types);
    const links = [];
    const byCode = new Map();
    best.entries.forEach((value, index) => {
      if (fidPattern.test(value)) return;
      const record = records.find(item => shortCode(item.short_url) === value);
      const url = record ? record.short_url.trim() : 'http://t.cn/' + value;
      const title = '视频 ' + (index + 1);
      links.push(title + ' ' + url);
      byCode.set(value, {short_url: url, long_url: 'https://t.cn/' + value, url_title: title, url_type: 0});
    });
    const changed = [];
    for (const key of ['text', 'text_raw']) {
      const old = post[key];
      if (!links.length || typeof old !== 'string' || /<a\s/i.test(old)) continue;
      const prefix = links.join('\n') + '\n\n';
      if (old.startsWith(prefix)) continue;
      const body = old.replace(/https?:\/\/t\.cn\/([a-z0-9]{4,24})(?![a-z0-9_/?#])/gi,
        (url, code) => byCode.has(code) ? '' : url).trim();
      post[key] = prefix + body;
      changed.push(key);
    }
    if (changed.length && (post.url_struct == null || Array.isArray(post.url_struct))) {
      const unrelated = records.filter(item => !byCode.has(shortCode(item.short_url)));
      post.url_struct = Array.from(byCode.values()).concat(unrelated);
    }
    const path = $request.url.split('?')[0];
    const source = path.endsWith('/profile/statuses/tab') ? 'profile' :
      /\/statuses\/show(?:\.json)?$/.test(path) ? 'detail' : 'feed';
    report('sample4 ' + source + ' ids=' + types + ' video=' + best.entries.length +
      ' image=' + best.pictures.length + ' prefix=' + links.length + ' changed=' + (changed.join('+') || '-'));
    return changed.length > 0;
  }

  function addMedia(posts) {
    if (!sample) return false;
    let changed = false;
    for (const entry of posts) {
      if (!entry || typeof entry !== 'object') continue;
      const status = entry.mblog || entry;
      for (const post of [status, status.retweeted_status]) {
        if (!post || post.deleted || post.is_deleted) continue;
        if ([post.idstr, post.mid, post.id].some(id => String(id) === sample)) {
          if (applySample(post)) changed = true;
        }
      }
    }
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
    if (listPath.test($request.url)) result = listResponse();
    else result = typeof $response === 'undefined' ? rewriteRequest($request.url) : convert($response);
  } catch (_) {
    result = report('conversion-error');
  }
  $done(result);
})();
