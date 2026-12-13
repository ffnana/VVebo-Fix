// VVebo 时间线修复。接口映射参照 suiyuran/stash 的 fix-vvebo-user-timeline.js。
(function () {
  const accountKey = 'vvebo_local_self_uid';
  const api = 'https://api.weibo.cn/2/';

  function rewriteRequest(path, params) {
    const targets = params.filter(param => /^uid(?:=|$)/.test(param));
    if (targets.length > 1) return {};
    const target = targets.length ? targets[0].slice('uid='.length) : '';
    if (targets.length && !/^[1-9]\d*$/.test(target)) return {};
    if (path === api + 'remind/unread_count') {
      if (target && $persistentStore.read(accountKey) !== target) {
        $persistentStore.write(target, accountKey);
      }
      return {};
    }
    if (path !== api + 'statuses/user_timeline') return {};
    if (target && params.some(param => /^user_id=.+/.test(param) && param !== 'user_id=' + target)) return {};
    // 只有完全缺少目标用户标识时才使用最近的本人 UID。
    if (!target && params.some(param => /^(?:screen_name|id|user_id|containerid)(?:=|$)/.test(param))) return {};
    const uid = target || $persistentStore.read(accountKey);
    if (!uid || !/^[1-9]\d*$/.test(uid)) return {};

    // 按原顺序保留参数及编码。只有缺少有效 since_id 时才转换 max_id。
    const hasCursor = params.some(param => /^since_id=.+/.test(param));
    const cursors = new Map();
    const query = [];
    for (const param of params) {
      if (!param || /^containerid=/.test(param)) continue;
      const cursor = param.match(/^(since_id|max_id)=(.*)$/);
      if (!cursor) {
        query.push(param);
        continue;
      }
      const [, name, value] = cursor;
      if (!value) continue;
      if (cursors.has(name)) {
        if (cursors.get(name) !== value) return {};
        continue;
      }
      cursors.set(name, value);
      query.push(hasCursor ? param : 'since_id=' + value);
    }
    query.push('containerid=230413' + uid + '_-_WEIBO_SECOND_PROFILE_WEIBO');
    return { url: api + 'profile/statuses/tab?' + query.join('&') };
  }

  function postId(post) {
    // 超出安全整数范围的数字 ID 可能已丢失精度，只用可靠的编号去重。
    for (const id of [post.idstr, post.id, post.mid]) {
      if (typeof id === 'string' && /^[1-9]\d*$/.test(id)) return id;
      if (Number.isSafeInteger(id) && id > 0) return String(id);
    }
    return null;
  }

  function isPinned(post) {
    return post.isTop === true || post.isTop === 1 || post.isTop === '1';
  }

  function convert(response) {
    if (response.status && response.status !== 200) return {};
    const data = JSON.parse(response.body);
    if (!data || typeof data !== 'object') return {};
    if (data.error || Number(data.error_code) || Number(data.ok) === 0) return {};
    if (Array.isArray(data.statuses)) return {};
    const page = Array.isArray(data.cards) ? data : data.data;
    if (!page || !Array.isArray(page.cards)) return {};

    const statuses = [];
    const positions = new Map();
    function collect(cards, depth) {
      for (const card of cards) {
        if (!card || typeof card !== 'object') continue;
        if (Array.isArray(card.card_group) && card.card_group.length && depth < 8) {
          collect(card.card_group, depth + 1);
          continue;
        }
        if (card.card_type !== 9 && card.card_type !== '9') continue;
        const post = card.mblog;
        if (!post || !(post.idstr || post.id || post.mid)) continue;
        const id = postId(post);
        const pinned = isPinned(post);
        const item = pinned && post.label == null ? {...post, label: '置顶'} : post;
        if (id && positions.has(id)) {
          const index = positions.get(id);
          if (pinned && !isPinned(statuses[index])) statuses[index] = item;
          continue;
        }
        if (id) positions.set(id, statuses.length);
        statuses.push(item);
      }
    }
    collect(page.cards, 0);
    const info = page.cardlistInfo || data.cardlistInfo || {};
    const cursor = info.since_id != null ? info.since_id : page.since_id;
    // 保留服务端的空页、提示和未知格式，避免把它们伪造成正常的空时间线。
    if (!statuses.length) return {};
    const total = page.total_number != null ? page.total_number : data.total_number;
    const result = { statuses, total_number: Number.isSafeInteger(total) && total >= statuses.length ? total : 100 };
    if (cursor != null) result.since_id = cursor;
    return { body: JSON.stringify(result) };
  }

  function handle(request) {
    if (request.method !== 'GET') return {};
    const separator = request.url.indexOf('?');
    if (separator < 0) return {};
    const path = request.url.slice(0, separator);
    const params = request.url.slice(separator + 1).split('&');
    if (typeof $response === 'undefined') return rewriteRequest(path, params);
    if (path !== api + 'profile/statuses/tab') return {};
    const containers = params.filter(param => param.startsWith('containerid='));
    if (containers.length !== 1 || !/^containerid=230413[1-9]\d*_-_WEIBO_SECOND_PROFILE_WEIBO$/.test(containers[0])) return {};
    return convert($response);
  }

  let result;
  try {
    result = handle($request);
  } catch (_) {
    result = {};
  }
  $done(result);
})();
