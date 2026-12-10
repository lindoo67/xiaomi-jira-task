/**
 * 脱敏 Mock Jira / CAS / Bot 数据（E2E 验收用例的唯一数据源）。
 *
 * 脱敏规则（与 tests/e2e/mock-jira-e2e.md 的检查清单一致）：
 * - 域名一律使用 RFC 2606 保留域 example.com，绝不出现内网真实域名；
 * - 邮箱一律使用 qa-bot@example.com 这类 example.com 邮箱；
 * - Issue Key 使用虚构项目前缀 BUG- 与三位编号；
 * - 不出现任何真实 PAT、CAS 密码、app_key、Cookie、真实人员姓名；
 * - 附件内容是可辨识的假数据（合成日志文本），体积与 contentBytes 严格一致。
 *
 * 该文件不依赖任何构建产物，可被 `node --test tests/e2e/*.test.mjs` 直接引用。
 */

export const MOCK_JIRA_ORIGIN = 'https://jira.example.com';
export const MOCK_CAS_ORIGIN = 'https://cas.example.com';

/** Mock Jira 中使用的虚构账号。 */
export const MOCK_USER = { displayName: 'QA Bot', name: 'qa-bot', emailAddress: 'qa-bot@example.com' };

/** 附件正文：确定性假内容，size 由字节长度推出，保证服务端返回与元数据一致。 */
const attachmentBodies = {
  '10101': [
    '--------- beginning of crash',
    '01-10 09:12:44.101  1200  1200 E AndroidRuntime: FATAL EXCEPTION: main',
    '01-10 09:12:44.118  1200  1200 E AndroidRuntime: java.lang.IllegalStateException: demo-only stack',
    '01-10 09:12:44.120  1200  1200 E AndroidRuntime: Caused by: java.lang.NullPointerException: demo-only cause',
    '--------- end of crash',
  ].join('\n'),
  '10102': [
    'demo tombstone for BUG-1001 (fake data, not a real device dump)',
    'signal 11 (SIGSEGV), fault addr 0x0, pid 1200, tid 1200',
  ].join('\n'),
  '10103': '%PDF-1.4 demo-only placeholder for BUG-1002 (fake bytes, not a real PDF)\n%%EOF\n',
};

/** 附件元数据：content 指向 Mock Jira 的下载路径。 */
const attachmentMeta = [
  { id: '10101', filename: 'logcat-2026-04-10.txt', mimeType: 'text/plain' },
  { id: '10102', filename: 'tombstone-2026-04-10.txt', mimeType: 'text/plain' },
  { id: '10103', filename: 'repro-steps.pdf', mimeType: 'application/pdf' },
];

/** 构造一条附件：size 与 contentBytes 严格一致。 */
function attachment(id, filename, mimeType) {
  const contentBytes = attachmentBodies[id];
  return {
    id,
    filename,
    size: Buffer.byteLength(contentBytes, 'utf8'),
    mimeType,
    content: `${MOCK_JIRA_ORIGIN}/secure/attachment/${id}/${filename}`,
    contentBytes,
  };
}

export const MOCK_ATTACHMENTS = {
  '10101': attachment('10101', 'logcat-2026-04-10.txt', 'text/plain'),
  '10102': attachment('10102', 'tombstone-2026-04-10.txt', 'text/plain'),
  '10103': attachment('10103', 'repro-steps.pdf', 'application/pdf'),
};

/** Mock 评论：作者一律是虚构的 Bot。 */
const commentMeta = {
  'BUG-1001': [
    {
      id: '90001',
      body: '复现步骤：连上热点后强杀 Wi-Fi 服务，10 秒内不重连。',
      author: { displayName: 'QA Bot', name: 'qa-bot' },
      created: '2026-04-09T10:02:11.000+0800',
    },
    {
      id: '90002',
      body: '附带的 logcat 里 crash 栈指向 demo-only 的 IllegalStateException。',
      author: { displayName: 'Dev Bot', name: 'dev-bot' },
      created: '2026-04-10T02:11:40.000+0800',
    },
  ],
  'BUG-1002': [
    {
      id: '90003',
      body: '附件里的 PDF 只有演示占位内容，用来验证下载与摘要流程。',
      author: { displayName: 'QA Bot', name: 'qa-bot' },
      created: '2026-04-08T16:40:00.000+0800',
    },
  ],
  'BUG-1003': [],
};

function fieldsFor(key, summary, description, status, updated, attachmentIds) {
  const comments = commentMeta[key] ?? [];
  return {
    summary,
    description,
    status: { name: status },
    assignee: { displayName: MOCK_USER.displayName, name: MOCK_USER.name },
    updated,
    attachment: attachmentIds.map((id) => {
      const { contentBytes, ...meta } = MOCK_ATTACHMENTS[id];
      return meta;
    }),
    comment: { comments: comments.map((c) => ({ ...c })) },
  };
}

/** Issue 详情（按 key 索引）。 */
export const MOCK_ISSUE_DETAILS = {
  'BUG-1001': {
    id: '10001',
    key: 'BUG-1001',
    fields: fieldsFor(
      'BUG-1001',
      '[Demo] 热点断开后无法自动重连',
      '设备连上演示热点后断开链路，服务不会自动重连。\n\n复现步骤见评论。',
      'In Progress',
      '2026-04-10T02:11:00.000+0800',
      ['10101', '10102']
    ),
  },
  'BUG-1002': {
    id: '10002',
    key: 'BUG-1002',
    fields: fieldsFor(
      'BUG-1002',
      '[Demo] 附件体积超过自动确认阈值',
      '用于验证 attachmentAutoConfirmMb 阈值的演示单。',
      'To Do',
      '2026-04-08T16:40:00.000+0800',
      ['10103']
    ),
  },
  'BUG-1003': {
    id: '10003',
    key: 'BUG-1003',
    fields: fieldsFor(
      'BUG-1003',
      '[Demo] 无附件、无评论的最小用例',
      '用于校验空附件与空评论时列表与详情不报错。',
      'Done',
      '2026-04-07T09:00:00.000+0800',
      []
    ),
  },
};

/** Mock 的 JQL → Issue 列表映射（大小写不敏感的字面匹配，便于测试断言）。 */
export const MOCK_JQL_CASES = [
  { jql: 'assignee = currentUser() ORDER BY updated DESC', keys: ['BUG-1001', 'BUG-1002', 'BUG-1003'] },
  { jql: 'issuetype = Bug AND text ~ "BUG-1001"', keys: ['BUG-1001'] },
  { jql: 'key = BUG-1002', keys: ['BUG-1002'] },
];

/** Mock 的 CAS x5 登录成功回执（结构与小米 CAS auto/login 一致）。 */
export const MOCK_CAS_LOGIN_OK = { status: 0, data: { redirect_to: `${MOCK_JIRA_ORIGIN}/sso/callback` } };

/** Mock 的 CAS 登录失败回执。 */
export const MOCK_CAS_LOGIN_FAILED = { status: 1001, data: { redirect_to: '' } };

/** Mock 的 Orca CLI 投递回执（BotBridge 期望 { ok: true, result: { message: { id } } }）。 */
export const MOCK_BOT_RECEIPT = {
  ok: true,
  result: { message: { id: 'mock-message-0001' }, chatId: 'mock-chat-0001' },
};

/** Mock 的 Bot 列表。 */
export const MOCK_BOTS = [
  { name: 'log-analyst', description: 'demo-only log analysis bot', kind: 'bot' },
  { name: 'crash-reviewer', description: 'demo-only crash review bot', kind: 'bot' },
];

/** Mock 的 Bot 回复正文（回填评论草稿的来源）。 */
export const MOCK_BOT_REPLY = [
  '## 结论',
  'logcat 中的 demo-only IllegalStateException 与断连重试路径相关。',
  '',
  '## 建议',
  '1. 在重连入口补充 demo 断言。',
  '2. 补充 tombstone 中 demo-only 崩溃点的埋点。',
].join('\n');

/** 组装 search 接口的响应体。 */
export function mockSearchResponse(jql, startAt = 0, maxResults = 30) {
  const matched = MOCK_JQL_CASES.find((c) => c.jql === jql)?.keys ?? Object.keys(MOCK_ISSUE_DETAILS);
  const page = matched.slice(startAt, startAt + maxResults);
  return {
    startAt,
    maxResults,
    total: matched.length,
    issues: page.map((key) => MOCK_ISSUE_DETAILS[key]),
  };
}

/** 校验脱敏：不允许出现内网域名、真实域名片段或疑似凭证。 */
export function findSensitiveLeaks(text) {
  const leaks = [];
  const forbidden = [
    { pattern: /mioffice\.cn/i, why: '内网 CAS 域名' },
    { pattern: /xiaomi\.com/i, why: '真实厂商域名' },
    { pattern: /https?:\/\/(?!jira\.example\.com|cas\.example\.com|localhost|127\.0\.0\.1)[a-z0-9.-]+\.[a-z]{2,}/i, why: '非 example.com 的外部域名' },
    { pattern: /\bBearer\s+[A-Za-z0-9._-]{12,}/, why: '疑似 Bearer 令牌' },
    { pattern: /\beyJ[A-Za-z0-9._-]{10,}/, why: '疑似 JWT' },
    { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, why: '私钥' },
  ];
  for (const { pattern, why } of forbidden) {
    const hit = pattern.exec(text);
    if (hit) leaks.push(`${why}: ${hit[0]}`);
  }
  return leaks;
}
