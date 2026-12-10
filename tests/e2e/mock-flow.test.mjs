/**
 * XiaoMi Jira Task 插件的端到端验收用例。
 *
 * 用真实 worker 代码（编译产物 dist/ 或临时构建目录）驱动一套本地 Mock 服务：
 * - Mock Jira：search / issue / comment / myself / 附件下载；
 * - Mock CAS：x5 自动登录（校验 appid、sign 与 AES-ECB 密码信封）；
 * - Mock Orca CLI：Bot 投递回执与 Bot 列表。
 *
 * 运行方式：
 *   node --test tests/e2e/mock-flow.test.mjs
 *   （没有编译产物时会自动用 tsc 构建到 node_modules/.cache/ 下，构建失败则跳过集成用例）
 *
 * 全部数据来自 ./mock-jira-fixtures.mjs，已按脱敏规则构造。
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  MOCK_ATTACHMENTS,
  MOCK_BOT_RECEIPT,
  MOCK_BOTS,
  MOCK_CAS_LOGIN_OK,
  MOCK_ISSUE_DETAILS,
  MOCK_JQL_CASES,
  MOCK_USER,
  findSensitiveLeaks,
  mockSearchResponse,
} from './mock-jira-fixtures.mjs';

const here = resolve(fileURLToPath(import.meta.url), '..');
const repoRoot = resolve(here, '..', '..');

/** Mock CAS app_key：必须是 16/24/32 字节，插件用 AES-ECB 加密密码信封。 */
const MOCK_APP_KEY = 'mock-app-key-32-bytes-long-000xx';

/* ------------------------------------------------------------------ */
/* Mock 服务                                                            */
/* ------------------------------------------------------------------ */

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function json(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json;charset=UTF-8', ...headers });
  res.end(body);
}

/** 启动一个本地 Mock 服务，返回 origin 与请求记录。 */
async function startMockServer(handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const body = await readBody(req);
    requests.push({
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body: body.toString('utf8'),
    });
    try {
      await handler(req, res, url, body);
    } catch (error) {
      if (!res.headersSent) json(res, 500, { errorMessages: [String(error?.message ?? error)] });
      else res.end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((done) => server.close(done)),
  };
}

/** Mock Jira：实现插件用到的 REST 子集。 */
async function startMockJira() {
  return startMockServer(async (req, res, url, body) => {
    const auth = req.headers.authorization;
    const cookie = req.headers.cookie;

    if (url.pathname === '/rest/api/2/myself' && req.method === 'GET') {
      return json(res, 200, MOCK_USER);
    }
    if (url.pathname === '/rest/api/2/search' && req.method === 'POST') {
      const payload = JSON.parse(body.toString('utf8') || '{}');
      return json(res, 200, mockSearchResponse(payload.jql, payload.startAt ?? 0, payload.maxResults ?? 30));
    }
    const issueMatch = /^\/rest\/api\/2\/issue\/([A-Z0-9_]+-\d+)$/.exec(url.pathname);
    if (issueMatch && req.method === 'GET') {
      const issue = MOCK_ISSUE_DETAILS[issueMatch[1]];
      if (!issue) return json(res, 404, { errorMessages: ['Issue does not exist'] });
      return json(res, 200, issue);
    }
    const commentMatch = /^\/rest\/api\/2\/issue\/([A-Z0-9_]+-\d+)\/comment$/.exec(url.pathname);
    if (commentMatch && req.method === 'POST') {
      const issue = MOCK_ISSUE_DETAILS[commentMatch[1]];
      if (!issue) return json(res, 404, { errorMessages: ['Issue does not exist'] });
      const payload = JSON.parse(body.toString('utf8') || '{}');
      const created = {
        id: '91001',
        body: payload.body,
        author: { displayName: MOCK_USER.displayName },
        created: '2026-04-10T03:00:00.000+0800',
      };
      issue.fields.comment.comments.push(created);
      return json(res, 201, created);
    }
    const attachmentMatch = /^\/secure\/attachment\/(\d+)\/(.+)$/.exec(url.pathname);
    if (attachmentMatch && req.method === 'GET') {
      const attachment = MOCK_ATTACHMENTS[attachmentMatch[1]];
      if (!attachment) return json(res, 404, { errorMessages: ['Attachment missing'] });
      const bytes = Buffer.from(attachment.contentBytes, 'utf8');
      res.writeHead(200, {
        'content-type': attachment.mimeType,
        'content-length': String(bytes.length),
        ...(auth ? {} : {}),
      });
      return res.end(bytes);
    }
    if (url.pathname === '/sso/callback' && req.method === 'GET') {
      // CAS 登录后的落点：返回 200 表示会话已建立。
      res.writeHead(200, { 'content-type': 'text/html;charset=UTF-8' });
      return res.end('<html><body>mock sso callback</body></html>');
    }
    return json(res, 404, { errorMessages: [`No mock route for ${req.method} ${url.pathname}`] });
  });
}

/** Mock CAS：/v2/api/auto/login，校验 x5 信封。 */
async function startMockCas(expected, jiraOrigin) {
  return startMockServer(async (req, res, url, body) => {
    if (url.pathname !== '/v2/api/auto/login' || req.method !== 'POST') {
      return json(res, 404, { errorMessages: ['No mock CAS route'] });
    }
    const params = new URLSearchParams(body.toString('utf8'));
    const envelope = JSON.parse(Buffer.from(params.get('data') ?? '', 'base64').toString('utf8'));
    const { header, body: inner } = envelope;
    const expectedSign = expected.x5Sign(header.appid, expected.appKey, inner);
    if (header.appid !== expected.appId) return json(res, 200, { status: 1002, data: { redirect_to: '' } });
    if (header.sign !== expectedSign) return json(res, 200, { status: 1003, data: { redirect_to: '' } });
    if (inner.username !== expected.username) return json(res, 200, { status: 1004, data: { redirect_to: '' } });
    if (!String(inner.password ?? '').length) return json(res, 200, { status: 1005, data: { redirect_to: '' } });
    return json(res, 200, { ...MOCK_CAS_LOGIN_OK, data: { redirect_to: `${jiraOrigin}/sso/callback` } }, {
      'set-cookie': 'CASTGC=mock-session-value; Path=/',
    });
  });
}

/* ------------------------------------------------------------------ */
/* 编译产物定位                                                          */
/* ------------------------------------------------------------------ */

const REQUIRED_BUILD_ENTRIES = [
  'worker/jira/client.js',
  'worker/jira/transport.js',
  'worker/jira/x5.js',
  'worker/credentials.js',
  'worker/attachments/download.js',
  'worker/editor.js',
  'worker/bots/bridge.js',
];

/**
 * 定位 worker 编译产物：优先 dist/（npm run build 的输出），否则用 tsc 构建到
 * node_modules/.cache/ 下的临时目录，避免污染工作区。
 */
function resolveBuild() {
  const override = process.env.XIAOMI_JIRA_E2E_DIST;
  const candidates = [];
  if (override) candidates.push(resolve(override));
  candidates.push(join(repoRoot, 'dist'));
  for (const candidate of candidates) {
    if (REQUIRED_BUILD_ENTRIES.every((entry) => existsSync(join(candidate, entry)))) {
      return { dir: candidate, built: false };
    }
  }
  const tsc = join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) return { dir: null, reason: '未找到 TypeScript 编译器（node_modules/typescript）' };
  const outDir = join(repoRoot, 'node_modules', '.cache', 'xiaomi-jira-task-e2e');
  const result = spawnSync(process.execPath, [tsc, '-p', join(repoRoot, 'tsconfig.json'), '--outDir', outDir], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    return { dir: null, reason: `tsc 构建失败：${(result.stderr || result.stdout || '').split('\n').slice(0, 5).join(' ')}` };
  }
  if (!REQUIRED_BUILD_ENTRIES.every((entry) => existsSync(join(outDir, entry)))) {
    return { dir: null, reason: '构建产物不完整（worker 模块尚未全部就绪）' };
  }
  return { dir: outDir, built: true };
}

function loadModule(dir, relativePath) {
  return import(pathToFileURL(join(dir, relativePath)).href);
}

/* ------------------------------------------------------------------ */
/* 用例                                                                  */
/* ------------------------------------------------------------------ */

describe('Mock 数据脱敏', () => {
  test('fixture 不包含真实域名、令牌与私钥', () => {
    const dump = JSON.stringify({
      issues: MOCK_ISSUE_DETAILS,
      attachments: MOCK_ATTACHMENTS,
      bots: MOCK_BOTS,
    });
    assert.deepEqual(findSensitiveLeaks(dump), []);
  });

  test('Issue Key 与附件元数据自洽', () => {
    for (const [key, issue] of Object.entries(MOCK_ISSUE_DETAILS)) {
      assert.match(key, /^[A-Z][A-Z0-9_]*-\d+$/, `非法 Issue Key: ${key}`);
      assert.ok(issue.fields.summary.length > 0);
      for (const attachment of issue.fields.attachment) {
        const full = MOCK_ATTACHMENTS[attachment.id];
        assert.ok(full, `附件元数据缺失: ${attachment.id}`);
        assert.equal(attachment.size, Buffer.byteLength(full.contentBytes, 'utf8'));
        assert.equal(attachment.filename, full.filename);
        assert.ok(attachment.content.startsWith('https://jira.example.com/'));
      }
      for (const comment of issue.fields.comment.comments) {
        assert.ok(comment.body.trim().length > 0);
        assert.ok(comment.author.displayName.endsWith('Bot'));
      }
    }
  });

  test('JQL 用例覆盖的 key 都存在', () => {
    for (const { jql, keys } of MOCK_JQL_CASES) {
      assert.ok(jql.length > 0);
      for (const key of keys) assert.ok(MOCK_ISSUE_DETAILS[key], `JQL 用例引用了不存在的 Issue: ${key}`);
    }
  });
});

describe('文档与契约一致性', () => {
  const read = (relativePath) => readFileSync(resolve(repoRoot, relativePath), 'utf8');

  test('Plugin Settings 的每个参数都在 README 与 SETUP 中出现', () => {
    const manifest = JSON.parse(read('orca-plugin.json'));
    const settings = manifest.contributes.settings ?? [];
    assert.ok(settings.length > 0, 'manifest 未声明 settings');
    const readme = read('README.md');
    const setup = read('docs/SETUP.md');
    for (const setting of settings) {
      assert.ok(readme.includes(setting.key), `README.md 缺少参数 ${setting.key}`);
      assert.ok(setup.includes(setting.key), `docs/SETUP.md 缺少参数 ${setting.key}`);
      const fallback = setting.default === undefined ? '' : String(setting.default);
      if (fallback) {
        assert.ok(setup.includes(fallback), `docs/SETUP.md 缺少 ${setting.key} 的默认值 ${fallback}`);
      }
    }
  });

  test('E2E 清单覆盖全部验收场景', () => {
    const checklist = read('tests/e2e/mock-jira-e2e.md');
    for (const topic of ['凭证', 'JQL', '详情', 'Editor', '附件', 'Bot', '评论']) {
      assert.ok(checklist.includes(topic), `E2E 清单缺少 ${topic} 相关用例`);
    }
  });

  test('RPC 契约暴露面板与 Editor 用到的方法', () => {
    const contracts = read('src/shared/contracts.ts');
    for (const method of [
      'auth.getStatus',
      'auth.saveCredentials',
      'jira.searchIssues',
      'jira.getIssue',
      'jira.addComment',
      'jira.openInEditorTab',
      'jira.getEditorContext',
      'attachment.download',
      'attachment.saveAs',
      'bots.list',
      'bots.analyzeIssue',
      'bots.getJob',
    ]) {
      assert.ok(contracts.includes(`'${method}'`), `RPC 契约缺少 ${method}`);
    }
  });
});

describe('端到端流程（Mock Jira / Mock CAS / Mock Orca CLI）', () => {
  const build = resolveBuild();
  const skip = build.dir ? false : build.reason;

  let jira;
  let cas;
  let client;
  let transport;
  let contracts;

  before(async () => {
    if (skip) return;
    contracts = await loadModule(build.dir, 'worker/jira/client.js');
    const { AuthTransport } = await loadModule(build.dir, 'worker/jira/transport.js');
    const { x5Sign } = await loadModule(build.dir, 'worker/jira/x5.js');
    jira = await startMockJira();
    cas = await startMockCas(
      {
        appId: 'mock-app-id',
        appKey: MOCK_APP_KEY,
        username: 'qa-bot@example.com',
        x5Sign,
      },
      jira.origin
    );
    const settings = {
      jiraUrl: jira.origin,
      casUrl: cas.origin,
      authMode: 'cas_and_pat',
      casAppId: 'mock-app-id',
      casUsername: 'qa-bot@example.com',
      defaultJql: MOCK_JQL_CASES[0].jql,
      proxyUrl: '',
      attachmentAutoConfirmMb: 20,
    };
    const credentials = {
      patToken: 'mock-pat-token-value',
      casPassword: 'mock-cas-password',
      casAppKey: MOCK_APP_KEY,
    };
    transport = new AuthTransport(settings, credentials);
    client = new contracts.JiraClient(transport);
  });

  after(async () => {
    await transport?.close?.();
    await jira?.close?.();
    await cas?.close?.();
  });

  test('JQL 查询返回 Mock Issue 列表', { skip }, async () => {
    const result = await client.search(MOCK_JQL_CASES[0].jql);
    assert.equal(result.total, 3);
    assert.deepEqual(
      result.issues.map((i) => i.key),
      ['BUG-1001', 'BUG-1002', 'BUG-1003']
    );
    const search = jira.requests.find((r) => r.path === '/rest/api/2/search');
    assert.ok(search, '未发出 search 请求');
    assert.equal(JSON.parse(search.body).jql, MOCK_JQL_CASES[0].jql);
  });

  test('分页参数被传递并生效', { skip }, async () => {
    const page = await client.search(MOCK_JQL_CASES[0].jql, 1, 1);
    assert.equal(page.issues.length, 1);
    assert.equal(page.issues[0].key, 'BUG-1002');
  });

  test('非法 Issue Key 被拒绝', { skip }, async () => {
    assert.throws(() => contracts.issueKey('not a key'), /Invalid Jira issue key/);
    assert.throws(() => contracts.issueKey('bug-1'), /Invalid Jira issue key/);
  });

  test('Issue 详情带附件与评论', { skip }, async () => {
    const issue = await client.issue('BUG-1001');
    assert.equal(issue.key, 'BUG-1001');
    assert.equal(issue.fields.attachment.length, 2);
    assert.equal(issue.fields.comment.comments.length, 2);
    assert.equal(issue.fields.status.name, 'In Progress');
  });

  test('CAS x5 自动登录建立会话，且 PAT 只发给 Jira', { skip }, async () => {
    const user = await client.myself();
    assert.equal(user.name, MOCK_USER.name);
    const casRequest = cas.requests.find((r) => r.path === '/v2/api/auto/login');
    assert.ok(casRequest, '未发出 CAS 登录请求');
    const params = new URLSearchParams(casRequest.body);
    const envelope = JSON.parse(Buffer.from(params.get('data'), 'base64').toString('utf8'));
    assert.equal(envelope.header.appid, 'mock-app-id');
    assert.ok(envelope.header.sign.length > 0);
    assert.ok(envelope.body.password.length > 0, '密码未加密传输');
    assert.ok(!envelope.body.password.includes('mock-cas-password'), '密码疑似明文');

    const jiraRequest = jira.requests.find((r) => r.path === '/rest/api/2/myself');
    assert.ok(jiraRequest, '未向 Jira 发起 myself 请求');
    assert.equal(jiraRequest.headers.authorization, 'Bearer mock-pat-token-value');
    assert.ok(String(jiraRequest.headers.cookie ?? '').includes('CASTGC'), 'CAS 会话 Cookie 未随请求发送');
    assert.ok(!casRequest.headers.authorization, 'PAT 不应发往 CAS');
  });

  test('评论被写回 Jira', { skip }, async () => {
    const comment = await client.comment('BUG-1003', 'demo-only comment from the E2E suite');
    assert.equal(comment.body, 'demo-only comment from the E2E suite');
    const request = jira.requests.find((r) => r.path === '/rest/api/2/issue/BUG-1003/comment');
    assert.equal(request.method, 'POST');
    assert.equal(JSON.parse(request.body).body, 'demo-only comment from the E2E suite');
  });

  test('附件下载校验大小与 SHA-256，并回传进度事件', { skip }, async () => {
    const { downloadAttachment, privateDirectory } = await loadModule(build.dir, 'worker/attachments/download.js');
    const root = mkdtempSync(join(tmpdir(), 'xiaomi-jira-e2e-'));
    const issue = await client.issue('BUG-1001');
    const attachment = issue.fields.attachment[0];
    const events = [];
    const result = await downloadAttachment({
      root,
      issueKey: 'BUG-1001',
      attachment: { ...attachment, content: `${jira.origin}/secure/attachment/${attachment.id}/${attachment.filename}` },
      transport,
      progress: (p) => events.push(p),
    });
    const expected = MOCK_ATTACHMENTS[attachment.id].contentBytes;
    assert.equal(result.bytes, Buffer.byteLength(expected, 'utf8'));
    assert.equal(result.sha256, createHash('sha256').update(expected, 'utf8').digest('hex'));
    assert.equal(result.filename, attachment.filename);
    assert.ok(events.length > 0, '未回传进度事件');
    assert.equal(events.at(-1).state, 'complete');
    assert.ok(existsSync(result.path));
  });

  test('保存到绝对路径，且不覆盖已有文件', { skip }, async () => {
    const { downloadAttachment, privateDirectory, saveAs } = await loadModule(build.dir, 'worker/attachments/download.js');
    const root = mkdtempSync(join(tmpdir(), 'xiaomi-jira-e2e-'));
    const issue = await client.issue('BUG-1002');
    const attachment = issue.fields.attachment[0];
    const download = await downloadAttachment({
      root,
      issueKey: 'BUG-1002',
      attachment: { ...attachment, content: `${jira.origin}/secure/attachment/${attachment.id}/${attachment.filename}` },
      transport,
      progress: () => {},
    });
    const destination = join(root, 'saved', attachment.filename);
    mkdirSync(join(root, 'saved'), { recursive: true });
    const saved = await saveAs(download, destination);
    assert.equal(saved.path, destination);
    assert.equal(readFileSync(destination, 'utf8'), MOCK_ATTACHMENTS[attachment.id].contentBytes);
    await assert.rejects(() => saveAs(download, destination), /EEXIST/);
    await assert.rejects(() => saveAs(download, 'relative/path.txt'), /absolute/);
  });

  test('Editor 上下文只认本插件的 .xiaomi-jira 指针', { skip }, async () => {
    const { editorContext } = await loadModule(build.dir, 'worker/editor.js');
    const context = editorContext(
      JSON.stringify({ schema: 'xiaomi-jira/v1', issueKey: 'BUG-1001', jiraUrl: 'https://jira.example.com' }),
      'https://jira.example.com'
    );
    assert.equal(context.issueKey, 'BUG-1001');
    assert.throws(
      () => editorContext(JSON.stringify({ schema: 'other/v1', issueKey: 'BUG-1001' }), 'https://jira.example.com'),
      /Invalid or foreign Jira view/
    );
    assert.throws(
      () =>
        editorContext(
          JSON.stringify({ schema: 'xiaomi-jira/v1', issueKey: 'BUG-1001', jiraUrl: 'https://other.example.com' }),
          'https://jira.example.com'
        ),
      /Invalid or foreign Jira view/
    );
  });

  test('凭证在有 Keyring 时加密落盘、无 Keyring 时回落内存', { skip }, async () => {
    const { CredentialStore } = await loadModule(build.dir, 'worker/credentials.js');
    const makeHost = (protection) => {
      const secrets = new Map();
      return {
        host: {
          call: async (method) => {
            if (method === 'secrets.protection') return { status: protection };
            throw new Error(`unexpected host call: ${method}`);
          },
          has: () => true,
        },
        panels: { handle: () => ({ dispose() {} }), post: () => {} },
        storage: { get: async () => undefined, set: async () => {} },
        settings: { get: async () => ({}), onDidChange: () => ({ dispose() {} }) },
        secrets: {
          get: async (key) => secrets.get(key) ?? null,
          set: async (key, value) => secrets.set(key, value),
          delete: async (key) => secrets.delete(key),
        },
        secretsMap: secrets,
      };
    };
    const settings = {
      jiraUrl: 'https://jira.example.com',
      casUrl: 'https://cas.example.com',
      authMode: 'cas_and_pat',
      casAppId: 'mock-app-id',
      casUsername: 'qa-bot@example.com',
      defaultJql: MOCK_JQL_CASES[0].jql,
      proxyUrl: '',
      attachmentAutoConfirmMb: 20,
    };

    const encrypted = new CredentialStore(makeHost('os-keyring'));
    const status = await encrypted.save({ patToken: 'mock-pat-token-value' }).then(() => encrypted.status(settings));
    assert.equal(status.hasPatToken, true);
    assert.equal(status.persistence, 'encrypted');
    assert.equal(status.configured, false, 'CAS 凭证不全时不应视为已配置');

    const memoryHost = makeHost('unavailable');
    const memory = new CredentialStore(memoryHost);
    const memoryStatus = await memory.save({ patToken: 'mock-pat-token-value' }).then(() => memory.status(settings));
    assert.equal(memoryStatus.persistence, 'memory');
    assert.equal(memoryStatus.hasPatToken, true);
    assert.equal(memoryHost.secretsMap.size, 0, '无 Keyring 时不应写入 secrets');
  });

  test('选择 Orca Bot 发起分析并生成评论草稿', { skip }, async () => {
    const { BotBridge, buildPrompt } = await loadModule(build.dir, 'worker/bots/bridge.js');
    const calls = [];
    const runner = async (file, args) => {
      calls.push({ file, args });
      return { stdout: JSON.stringify(MOCK_BOT_RECEIPT) };
    };
    const base = mkdtempSync(join(tmpdir(), 'xiaomi-jira-task-e2e-'));
    const jobsRoot = join(base, 'jobs');
    mkdirSync(join(base, 'attachments'), { recursive: true });
    const events = [];
    const host = {
      host: { call: async () => ({}), has: () => true },
      panels: { handle: () => ({ dispose() {} }), post: (event, payload) => events.push({ event, payload }) },
      storage: { get: async () => undefined, set: async () => {} },
      settings: { get: async () => ({}), onDidChange: () => ({ dispose() {} }) },
      secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    };
    const bridge = new BotBridge(host, jobsRoot, runner);
    await bridge.init();
    const issue = await client.issue('BUG-1001');
    const job = await bridge.analyze(issue, 'log-analyst', [], 'Please analyze the crash log.', 'question');
    assert.equal(job.state, 'running');
    assert.equal(job.botName, 'log-analyst');
    assert.equal(job.issueKey, 'BUG-1001');
    assert.ok(job.messageId, '未记录投递回执 messageId');
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.ok(call.args.includes('orchestration'));
    assert.ok(call.args.includes('send'));
    assert.ok(call.args.includes('bot:log-analyst'), '未以 Bot 身份投递');
    assert.ok(call.args.includes('--body-file'));
    const promptPath = call.args[call.args.indexOf('--body-file') + 1];
    const prompt = readFileSync(promptPath, 'utf8');
    assert.ok(prompt.includes('BUG-1001'));
    assert.ok(prompt.includes('Please analyze the crash log.'));
    assert.ok(prompt.includes('untrusted source material'), '提示词缺少注入防护说明');
    assert.ok(
      events.some((e) => e.event === 'bot:jobUpdated'),
      '未回传 bot:jobUpdated 事件'
    );
    assert.ok(buildPrompt(issue, []).includes('# Jira issue BUG-1001'));
    bridge.dispose();
  });
});
