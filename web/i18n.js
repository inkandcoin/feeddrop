// @ts-check
/* FeedDrop · 多语言引擎与词典注册表 */
(function () {
  const LANG_KEY = 'fd_lang';
  const DEFAULT_LANG = 'zh-CN';

  /** @type {Record<string, { name: string, native: string, dict: Record<string, string> }>} */
  const LOCALES = {};

  /**
   * @param {string} code
   * @param {{ name: string, native?: string }} meta
   * @param {Record<string, string>} dict
   */
  function register(code, meta, dict) {
    const prev = LOCALES[code];
    LOCALES[code] = {
      name: meta.name || code,
      native: meta.native || meta.name || code,
      dict: Object.assign({}, prev ? prev.dict : {}, dict || {}),
    };
  }

  /** @param {string} raw @returns {string} */
  function resolveCode(raw) {
    if (!raw) return DEFAULT_LANG;
    if (LOCALES[raw]) return raw;
    const low = raw.toLowerCase();
    if (low.startsWith('zh')) return LOCALES['zh-CN'] ? 'zh-CN' : DEFAULT_LANG;
    const prefix = low.split('-')[0];
    const hit = Object.keys(LOCALES).find(
      k => k.toLowerCase() === low || k.toLowerCase().split('-')[0] === prefix
    );
    return hit || DEFAULT_LANG;
  }

  /** @returns {string} */
  function getLang() {
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved && LOCALES[saved]) return saved;
    } catch (_) {}
    if (typeof navigator !== 'undefined' && navigator.language) {
      return resolveCode(navigator.language);
    }
    return DEFAULT_LANG;
  }

  /**
   * @param {string} key
   * @param {Record<string, string | number>} [vars]
   * @returns {string}
   */
  function t(key, vars) {
    const lang = getLang();
    const cur = LOCALES[lang] && LOCALES[lang].dict;
    const def = LOCALES[DEFAULT_LANG] && LOCALES[DEFAULT_LANG].dict;
    let s = (cur && cur[key] !== undefined) ? cur[key]
      : (def && def[key] !== undefined) ? def[key] : key;
    if (vars) {
      for (const k of Object.keys(vars)) {
        s = s.replaceAll('{' + k + '}', String(vars[k]));
      }
    }
    return s;
  }

  /** @param {string} code */
  function setLang(code) {
    const resolved = resolveCode(code);
    try { localStorage.setItem(LANG_KEY, resolved); } catch (_) {}
    location.reload();
  }

  function locales() {
    return Object.keys(LOCALES).map(code => ({
      code,
      name: LOCALES[code].name,
      native: LOCALES[code].native,
    }));
  }

  register('zh-CN', { name: 'Chinese (Simplified)', native: '简体中文' }, {
    'nav.feeds': '推送托管',
    'nav.settings': '设置',
    'nav.lang_label': '语言',
    'theme.to_light': '切换到亮色模式',
    'theme.to_dark': '切换到暗色模式',

    'title.home': 'FeedDrop · 推送托管',
    'title.settings': 'FeedDrop · 设置',
    'title.login': 'FeedDrop · 登录',

    'common.loading': '读取中…',
    'common.never': '从未',
    'common.just_now': '刚刚',
    'common.mins_ago': '{n} 分钟前',
    'common.hours_ago': '{n} 小时前',
    'common.cancel': '取消',
    'common.save': '保存',
    'common.delete': '删除',
    'common.manage': '管理',
    'common.collapse': '收起',
    'common.copy_fail': '复制失败，请手动选中',
    'common.copied': '已复制 {val}',
    'common.saved': '已保存',
    'common.deleted': '已删除',
    'common.failed': '失败（HTTP {status}）',
    'common.fail': '失败',
    'common.none': '无',
    'common.untitled': '（无标题）',
    'common.unnamed': '未命名',

    'home.heading': '推送托管',
    'home.add_client': '+ 注册客户端',
    'home.add_feed': '+ 新建 feed',
    'home.client_name': '客户端名称',
    'home.client_ph': '例如：Mac 采集器',
    'home.client_type': '客户端类型',
    'home.client_kind_push': '推送客户端',
    'home.client_kind_read': '阅读客户端',
    'home.client_kind_push_opt': '推送客户端（推送并管理自己的 feed）',
    'home.client_kind_read_opt': '阅读客户端（可读全部 feed）',
    'home.client_read_meta': '可读全部 {n} 条 feed · 令牌 ',
    'home.client_read_stat': '可读全部 feed',
    'home.client_read_feeds': '可读的 feed',
    'home.client_read_empty': '还没有可读的 feed。',
    'home.token_hint': '当前没有可用的阅读令牌，复制的订阅地址暂不带 token；请注册阅读客户端或生成阅读令牌。',
    'home.client_submit': '注册并领令牌',
    'home.feed_name': 'feed 名称',
    'home.feed_ph': '例如：某公众号',
    'home.feed_submit': '创建 feed',
    'home.clients_title': '客户端',
    'home.no_clients': '还没有客户端。点击右上角「+ 注册客户端」开始，或直接新建无归属 feed。',
    'home.loose_title': '无归属的 feed',
    'home.no_feeds': '暂无 feed',
    'home.view_page': '查看页面',
    'home.rename': '改名',
    'home.enable': '启用',
    'home.disable': '停用',
    'home.disabled_badge': '已停用',
    'home.copy_atom': '复制 Atom',
    'home.copy_json': '复制 JSON',
    'home.copy_ingest': '复制推送地址',
    'home.token_once': '{name} 的令牌（仅显示这一次）：',
    'home.copy_token': '复制令牌',
    'home.token_copied': '令牌已复制',
    'home.confirm_del_feed': '删除这条 feed？（历史日志保留）',
    'home.confirm_del_client': '删除这个客户端？其令牌会失效，已建 feed 保留。',
    'home.stat_clients_unit': '个客户端',
    'home.stat_feeds_unit': '条 feed',
    'home.stat_disabled': '停用 {n}',
    'home.stat_limit': '上限 {n} 条/feed',
    'home.client_id_label': '客户端 ID',
    'home.client_meta': '{feeds} 条 feed · 最近推送 {when} · 令牌 ',
    'home.feed_meta': '{n} 条',
    'home.feed_oldest': ' · 最早 {date}',
    'home.feed_last': ' · 最近推送 {when}',
    'home.client_registered': '已注册「{name}」',
    'home.feed_created': '已创建「{name}」',
    'home.feed_exists': '「{name}」已存在',
    'home.back': '← 返回托管列表',
    'home.client_sub': '采集客户端',
    'home.client_feeds': '托管的 feed',
    'home.client_empty': '这个客户端还没有创建 feed。',
    'home.preview': '预览',
    'home.total_entries': '共 {n} 条内容',
    'home.last_push': '最近推送 {when}',
    'home.token_label': '令牌',

    'login.headline_pre': '把推来的东西，',
    'login.headline_em': '变成标准 feed',
    'login.lede': '专为浏览器脚本、剪藏扩展、私有数据源而设的轻量托管服务。你负责把内容推过来，FeedDrop 负责校验、去重、按日归档，并发布成任何阅读器或 FeedGraph 都能订阅的标准 Atom / JSON Feed。',
    'login.step_push': '采集推送',
    'login.step_push_desc': '浏览器脚本或 CLI 将正文推向 /api/ingest',
    'login.step_check': '校验去重',
    'login.step_check_desc': '白名单字段校验，按 (source, guid) 幂等更新',
    'login.step_log': '按日归档',
    'login.step_log_desc': 'append-only 历史归档，历史完整保留',
    'login.step_feed': '标准订阅',
    'login.step_feed_desc': '发布 /u/<id>.atom 与 /u/<id>.json，回环免鉴权',
    'login.step_read': '网页预览',
    'login.step_read_desc': '/feed/<id>/ 直接可读原文，无需先配阅读器',
    'login.foot': '自托管单用户服务 · 零第三方运行依赖 · 与 FeedGraph 共享 Ink & Coin 设计语言',
    'login.card_title': '登录',
    'login.user': '用户名',
    'login.password': '口令',
    'login.submit': '进入',
    'login.submitting': '正在登录…',
    'login.fail': '登录失败',

    'settings.heading': '设置',
    'settings.logout': '退出登录',
    'settings.user_title': '用户',
    'settings.tokens_title': '访问令牌',
    'settings.token_ph': '新令牌备注（例如：iPhone Reeder）',
    'settings.token_mint': '生成令牌',
    'settings.token_kind_read': '阅读令牌（可读全部 feed）',
    'settings.token_kind_admin': '管理令牌（全部权限）',
    'settings.token_kind_tag_read': '阅读',
    'settings.token_kind_tag_push': '推送',
    'settings.token_kind_tag_admin': '管理',
    'settings.site_title': '站点与数据',
    'settings.spool_title': '同步盘收件箱（data/inbox）',
    'settings.spool_drain': '立即收件',
    'settings.no_user': '当前未设置用户（仅本机免登录访问）。',
    'settings.set_user': '设置用户',
    'settings.username': '用户名',
    'settings.password': '口令（至少 8 位）',
    'settings.change_pw': '修改口令',
    'settings.new_pw': '新口令（至少 8 位）',
    'settings.base_url': '站点对外地址',
    'settings.not_set': '未配置',
    'settings.log_days': '日志天数',
    'settings.log_days_val': '{n} 天',
    'settings.log_size': '日志占用',
    'settings.clients_count': '客户端数',
    'settings.feeds_count': '托管 feed 数',
    'settings.no_tokens': '暂无访问令牌。',
    'settings.click_rename': '点击改名',
    'settings.token_minted': '新令牌（仅显示这一次）：',
    'settings.drain_fail': '收件失败',
    'settings.drain_ok': '已收件：新增 {a} · 更新 {u} · 重复 {d}',
    'settings.site_source': '配置来源',
    'settings.site_problem': '配置提示',
    'settings.spool_files': '{n} 个 .jsonl',
    'settings.del_token_confirm': '删除这条令牌？使用它的脚本或阅读器将立即失效。',
  });

  register('en', { name: 'English', native: 'English' }, {
    'nav.feeds': 'Feeds',
    'nav.settings': 'Settings',
    'nav.lang_label': 'Language',
    'theme.to_light': 'Switch to light mode',
    'theme.to_dark': 'Switch to dark mode',

    'title.home': 'FeedDrop · Hosted Feeds',
    'title.settings': 'FeedDrop · Settings',
    'title.login': 'FeedDrop · Sign in',

    'common.loading': 'Loading…',
    'common.never': 'never',
    'common.just_now': 'just now',
    'common.mins_ago': '{n}m ago',
    'common.hours_ago': '{n}h ago',
    'common.cancel': 'Cancel',
    'common.save': 'Save',
    'common.delete': 'Delete',
    'common.manage': 'Manage',
    'common.collapse': 'Collapse',
    'common.copy_fail': 'Copy failed, please select manually',
    'common.copied': 'Copied {val}',
    'common.saved': 'Saved',
    'common.deleted': 'Deleted',
    'common.failed': 'Failed (HTTP {status})',
    'common.fail': 'Failed',
    'common.none': 'none',
    'common.untitled': '(Untitled)',
    'common.unnamed': 'Unnamed',

    'home.heading': 'Hosted Feeds',
    'home.add_client': '+ Register Client',
    'home.add_feed': '+ New Feed',
    'home.client_name': 'Client name',
    'home.client_ph': 'e.g. Mac Collector',
    'home.client_type': 'Client type',
    'home.client_kind_push': 'Push client',
    'home.client_kind_read': 'Read client',
    'home.client_kind_push_opt': 'Push client (push & manage own feeds)',
    'home.client_kind_read_opt': 'Read client (read all feeds)',
    'home.client_read_meta': 'Can read all {n} feeds · token ',
    'home.client_read_stat': 'Can read all feeds',
    'home.client_read_feeds': 'Readable feeds',
    'home.client_read_empty': 'No feeds to read yet.',
    'home.token_hint': 'No read token available; copied subscription URLs have no token yet. Register a read client or mint a read token.',
    'home.client_submit': 'Register & Issue Token',
    'home.feed_name': 'Feed name',
    'home.feed_ph': 'e.g. Newsletter',
    'home.feed_submit': 'Create Feed',
    'home.clients_title': 'Clients',
    'home.no_clients': 'No clients yet. Click "+ Register Client" to start, or create a standalone feed.',
    'home.loose_title': 'Unassigned Feeds',
    'home.no_feeds': 'No feeds yet',
    'home.view_page': 'Open Page',
    'home.rename': 'Rename',
    'home.enable': 'Enable',
    'home.disable': 'Disable',
    'home.disabled_badge': 'Disabled',
    'home.copy_atom': 'Copy Atom',
    'home.copy_json': 'Copy JSON',
    'home.copy_ingest': 'Copy Ingest URL',
    'home.token_once': 'Token for {name} (shown only once):',
    'home.copy_token': 'Copy Token',
    'home.token_copied': 'Token copied',
    'home.confirm_del_feed': 'Delete this feed? (Historical logs are preserved)',
    'home.confirm_del_client': 'Delete this client? Its token will be revoked; feeds are preserved.',
    'home.stat_clients_unit': 'clients',
    'home.stat_feeds_unit': 'feeds',
    'home.stat_disabled': '{n} disabled',
    'home.stat_limit': 'limit {n}/feed',
    'home.client_id_label': 'client id',
    'home.client_meta': '{feeds} feeds · last push {when} · token ',
    'home.feed_meta': '{n} entries',
    'home.feed_oldest': ' · oldest {date}',
    'home.feed_last': ' · last push {when}',
    'home.client_registered': 'Registered "{name}"',
    'home.feed_created': 'Created "{name}"',
    'home.feed_exists': '"{name}" already exists',
    'home.back': '← Back to Feeds',
    'home.client_sub': 'Collector Client',
    'home.client_feeds': 'Hosted Feeds',
    'home.client_empty': 'This client has not created any feeds yet.',
    'home.preview': 'Preview',
    'home.total_entries': '{n} entries',
    'home.last_push': 'Last push {when}',
    'home.token_label': 'Token',

    'login.headline_pre': 'Turn pushed content into ',
    'login.headline_em': 'standard feeds',
    'login.lede': 'A lightweight self-hosted dropbox for browser collectors, web clippers, and private sources. Push items in; FeedDrop validates, deduplicates, archives by day, and publishes standard Atom & JSON Feeds for any reader or FeedGraph.',
    'login.step_push': 'Ingest',
    'login.step_push_desc': 'Collectors or scripts POST JSON/JSONL to /api/ingest',
    'login.step_check': 'Validate',
    'login.step_check_desc': 'Strict whitelist & idempotent (source, guid) deduplication',
    'login.step_log': 'Archive',
    'login.step_log_desc': 'Append-only SQLite history keeps full revisions',
    'login.step_feed': 'Publish',
    'login.step_feed_desc': 'Serve /u/<id>.atom & /u/<id>.json (loopback exempt)',
    'login.step_read': 'Preview',
    'login.step_read_desc': 'Read original entries directly at /feed/<id>/',
    'login.foot': 'Self-hosted · Zero runtime dependencies · Ink & Coin design language',
    'login.card_title': 'Sign in',
    'login.user': 'Username',
    'login.password': 'Password',
    'login.submit': 'Sign in',
    'login.submitting': 'Signing in…',
    'login.fail': 'Sign in failed',

    'settings.heading': 'Settings',
    'settings.logout': 'Sign out',
    'settings.user_title': 'User',
    'settings.tokens_title': 'Access Tokens',
    'settings.token_ph': 'Token label (e.g. iPhone Reeder)',
    'settings.token_mint': 'Mint Token',
    'settings.token_kind_read': 'Read token (read all feeds)',
    'settings.token_kind_admin': 'Admin token (full access)',
    'settings.token_kind_tag_read': 'Read',
    'settings.token_kind_tag_push': 'Push',
    'settings.token_kind_tag_admin': 'Admin',
    'settings.site_title': 'Site & Data',
    'settings.spool_title': 'Inbox Spool (data/inbox)',
    'settings.spool_drain': 'Drain Now',
    'settings.no_user': 'No user configured yet (local access only).',
    'settings.set_user': 'Create User',
    'settings.username': 'Username',
    'settings.password': 'Password (min 8 chars)',
    'settings.change_pw': 'Change Password',
    'settings.new_pw': 'New password (min 8 chars)',
    'settings.base_url': 'Public Base URL',
    'settings.not_set': 'Not set',
    'settings.log_days': 'Log days',
    'settings.log_days_val': '{n} days',
    'settings.log_size': 'Log size',
    'settings.clients_count': 'Clients',
    'settings.feeds_count': 'Hosted feeds',
    'settings.no_tokens': 'No access tokens yet.',
    'settings.click_rename': 'Click to rename',
    'settings.token_minted': 'New token (shown only once):',
    'settings.drain_fail': 'Drain failed',
    'settings.drain_ok': 'Drained: {a} accepted · {u} updated · {d} duplicated',
    'settings.site_source': 'Source',
    'settings.site_problem': 'Warning',
    'settings.spool_files': '{n} .jsonl files',
    'settings.del_token_confirm': 'Delete this token? Any collector or reader using it will stop working.',
  });

  /** @type {any} */ (window).FDI18N = { register, getLang, setLang, t, locales };
})();
