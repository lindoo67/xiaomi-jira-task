/**
 * Formatting, JQL presets, attachment classification, and auth diagnostic helpers.
 */

export const DEFAULT_SETTINGS = Object.freeze({
  jiraUrl: '',
  casUrl: '',
  authMode: 'cas_and_pat',
  casAppId: '',
  casUsername: '',
  defaultJql: 'assignee = currentUser() ORDER BY updated DESC',
  proxyUrl: '',
  attachmentAutoConfirmMb: 20,
});

export const DEFAULT_EDITOR_PREFERENCES = Object.freeze({
  defaultEditorWorkspace: '',
  clickIssueOpensEditor: true,
});

export const JQL_PRESETS = Object.freeze([
  {
    id: 'assigned_to_me',
    label: '分配给我',
    jql: 'assignee = currentUser() ORDER BY updated DESC',
  },
  {
    id: 'reported_by_me',
    label: '我报告的',
    jql: 'reporter = currentUser() ORDER BY updated DESC',
  },
  {
    id: 'recently_updated',
    label: '最近更新',
    jql: 'updated >= -7d ORDER BY updated DESC',
  },
]);

const LOG_EXTENSIONS = [
  '.log',
  '.txt',
  '.zip',
  '.gz',
  '.tgz',
  '.tar',
  '.xz',
  '.7z',
  '.bz2',
  '.out',
  '.err',
  '.trace',
  '.anr',
  '.tombstone',
  '.bugreport',
  '.dmp',
  '.crash',
  '.json',
  '.xml',
  '.csv',
];

const LOG_NAME_PATTERNS = /(?:logcat|dmesg|kmsg|kernel|panic|bugreport|tombstone|anr|trace|dump|syslog)/i;

/**
 * Determines whether an attachment should be auto-selected for Orca Bot log analysis.
 */
export function isLogLikeAttachment(attachment) {
  if (!attachment || typeof attachment !== 'object') return false;
  const name = String(attachment.filename || '').trim().toLowerCase();
  const mime = String(attachment.mimeType || '').trim().toLowerCase();
  if (!name) return false;
  if (LOG_EXTENSIONS.some((ext) => name.endsWith(ext))) return true;
  if (LOG_NAME_PATTERNS.test(name)) return true;
  if (mime.startsWith('text/') || mime === 'application/zip' || mime === 'application/gzip') {
    return true;
  }
  return false;
}

/**
 * Checks if an attachment exceeds the configured auto-confirmation limit in MB.
 */
export function isLargeAttachment(sizeBytes, autoConfirmMb = DEFAULT_SETTINGS.attachmentAutoConfirmMb) {
  const bytes = Number(sizeBytes);
  const limitMb = Number.isFinite(Number(autoConfirmMb)) && Number(autoConfirmMb) >= 0
    ? Number(autoConfirmMb)
    : DEFAULT_SETTINGS.attachmentAutoConfirmMb;
  if (!Number.isFinite(bytes) || bytes <= 0) return false;
  return bytes > limitMb * 1024 * 1024;
}

/**
 * Formats byte counts into readable strings (B, KB, MB, GB).
 */
export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '未知大小';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/**
 * Formats ISO date strings into compact local timestamps.
 */
export function formatDateTime(isoString) {
  if (!isoString) return '未知时间';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  const pad = (v) => String(v).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Formats relative time against `nowMs` (default Date.now()).
 */
export function formatRelativeTime(isoString, nowMs = Date.now()) {
  if (!isoString) return '未知时间';
  const date = new Date(isoString);
  const ts = date.getTime();
  if (Number.isNaN(ts)) return String(isoString);
  const diffMin = Math.floor((nowMs - ts) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return formatDateTime(isoString).slice(0, 10);
}

/**
 * Formats authMode enum into Chinese human-readable description.
 */
export function formatAuthModeLabel(authMode) {
  switch (authMode) {
    case 'cas_and_pat':
      return 'CAS 网关 + Jira PAT 双重认证';
    case 'cas_only':
      return '仅 CAS 网关会话认证';
    case 'pat_only':
      return '仅 Jira PAT Token 认证';
    default:
      return String(authMode || 'cas_and_pat');
  }
}

/**
 * Classifies Jira status badge tone: 'done' | 'progress' | 'todo'
 */
export function classifyStatusTone(status) {
  const catKey = String(status?.statusCategory?.key || '').toLowerCase();
  const name = String(status?.name || '').toLowerCase();
  if (catKey === 'done' || /resolved|closed|done|完成|已解决|已关闭|验证通过/.test(name)) {
    return 'done';
  }
  if (catKey === 'indeterminate' || /progress|review|testing|处理中|进行中|修复中|验证中|分析中/.test(name)) {
    return 'progress';
  }
  return 'todo';
}

/**
 * Classifies Jira priority badge tone: 'critical' | 'high' | 'medium' | 'low'
 */
export function classifyPriorityTone(priorityName) {
  const name = String(priorityName || '').toLowerCase();
  if (/blocker|critical|highest|p0|s0|紧急|阻塞|致命/.test(name)) return 'critical';
  if (/major|high|p1|s1|高|严重/.test(name)) return 'high';
  if (/minor|low|trivial|lowest|p3|p4|低|轻微/.test(name)) return 'low';
  return 'medium';
}

/**
 * Extracts readable Bot specialty / summary from BotInfo returned by `bots.list`.
 */
export function extractBotSpecialty(bot) {
  if (!bot || typeof bot !== 'object') return '';
  for (const field of ['specialty', 'description', 'summary', 'role', 'agent', 'title', 'model']) {
    if (typeof bot[field] === 'string' && bot[field].trim()) {
      return bot[field].trim();
    }
  }
  return '通用问题诊断与代码日志分析';
}

/**
 * Classifies an RPC error to detect session expiration and generate actionable CAS/PAT diagnostics.
 */
export function classifyAuthError(error, authMode = 'cas_and_pat') {
  const raw = error instanceof Error ? error.message : String(error || '未知连接错误');
  const isSessionExpired =
    /HTTP\s*(?:401|403)\b|login\s+(?:page|HTML)|non-JSON\s+response|unauthorized|session\s+expired|cas.*(?:fail|login|ticket|expired)|认证失败|会话过期|未登录/i.test(
      raw,
    );

  let diagnosticHint = '';
  if (/login\s+(?:page|HTML)|non-JSON\s+response/i.test(raw)) {
    diagnosticHint =
      authMode === 'pat_only'
        ? 'Jira 返回了登录重定向页而非 JSON：当前内网网关可能强制要求 CAS 认证，建议在插件设置将 authMode 切换为 cas_and_pat 并填写 CAS 凭证。'
        : 'Jira 返回了 CAS 登录页而非 JSON：CAS 会话已过期或 CAS 用户名/密码/AppKey 不匹配，请更新 CAS 凭证后点击“测试连接”。';
  } else if (/HTTP\s*401\b/i.test(raw)) {
    diagnosticHint = 'HTTP 401 未授权：PAT Token 无效、已过期或账号未放行 API 访问权限。';
  } else if (/HTTP\s*403\b/i.test(raw)) {
    diagnosticHint = 'HTTP 403 拒绝访问：账号触发了 Jira 验证码校验（CAPTCHA）或无权访问该资源，请先在浏览器登录一次 Jira 解除风控后再重试。';
  } else if (/jiraUrl|Invalid URL|ERR_INVALID_URL/i.test(raw)) {
    diagnosticHint = '未配置有效的 jiraUrl：请先在 Orca「设置 → 插件 → XiaoMi Jira Task」中配置 Jira 服务地址。';
  }

  return {
    message: raw,
    isSessionExpired,
    diagnosticHint,
  };
}
