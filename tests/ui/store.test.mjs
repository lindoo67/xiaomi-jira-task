import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrcaBridge } from '../../src/ui/rpc.js';
import { createJiraStore } from '../../src/ui/store.js';

function createMockHost(overrides = {}) {
  const rpcCalls = [];
  const eventHandlers = new Map();

  let authStatus = {
    configured: false,
    hasPatToken: false,
    hasCasPassword: false,
    hasCasAppKey: false,
    persistence: 'memory',
    authMode: 'cas_and_pat',
    ...(overrides.initialAuthStatus || {}),
  };

  const sampleIssues = [
    {
      id: '10001',
      key: 'MIUI-4021',
      fields: {
        summary: '充电至 85% 偶发内核 PMIC watchdog panic',
        description: 'h2. 现象\n插入 120W 快充后触发内核重启。',
        status: { name: '处理中', statusCategory: { key: 'indeterminate' } },
        issuetype: { name: 'Bug' },
        priority: { name: 'P0 Blocker' },
        assignee: { displayName: '张工' },
        reporter: { displayName: '李工' },
        created: '2026-12-09T10:00:00.000+0800',
        updated: '2026-12-10T11:30:00.000+0800',
        labels: ['charging', 'panic'],
        components: [{ name: 'BSP-Power' }],
        attachment: [
          { id: 'att-log', filename: 'last_kmsg.log', size: 128 * 1024, mimeType: 'text/plain', content: 'https://jira.example.com/secure/attachment/1/last_kmsg.log' },
          { id: 'att-zip', filename: 'bugreport-big.zip', size: 32 * 1024 * 1024, mimeType: 'application/zip', content: 'https://jira.example.com/secure/attachment/2/bugreport-big.zip' },
          { id: 'att-img', filename: 'screen.png', size: 240 * 1024, mimeType: 'image/png', content: 'https://jira.example.com/secure/attachment/3/screen.png' },
        ],
        comment: {
          comments: [
            { id: 'c-1', body: '已上传整机 dmesg 日志', author: { displayName: '李工' }, created: '2026-12-09T10:15:00.000+0800' },
          ],
        },
      },
    },
  ];

  const host = {
    plugin: {
      async request(method, params) {
        rpcCalls.push([method, params]);
        if (overrides.onRequest) {
          const intercepted = await overrides.onRequest(method, params);
          if (intercepted !== undefined) return intercepted;
        }
        switch (method) {
          case 'auth.getStatus':
            return { ...authStatus };
          case 'auth.saveCredentials':
            authStatus = {
              ...authStatus,
              hasPatToken: authStatus.hasPatToken || Boolean(params.patToken),
              hasCasPassword: authStatus.hasCasPassword || Boolean(params.casPassword),
              hasCasAppKey: authStatus.hasCasAppKey || Boolean(params.casAppKey),
            };
            authStatus.configured = Boolean(
              authStatus.hasPatToken && authStatus.hasCasPassword && authStatus.hasCasAppKey,
            );
            return { ...authStatus };
          case 'auth.testConnection':
            return { ok: true, user: { displayName: 'LinDoo', name: 'lindoo' } };
          case 'auth.clearCredentials':
            authStatus = {
              ...authStatus,
              configured: false,
              hasPatToken: false,
              hasCasPassword: false,
              hasCasAppKey: false,
            };
            return { ...authStatus };
          case 'jira.searchIssues':
            return {
              issues: sampleIssues,
              startAt: params?.startAt ?? 0,
              maxResults: params?.maxResults ?? 20,
              total: 45,
            };
          case 'jira.getIssue':
            return structuredClone(sampleIssues[0]);
          case 'jira.addComment':
            return {
              id: 'c-2',
              body: params.body,
              author: { displayName: 'LinDoo' },
              created: '2026-12-10T18:00:00.000+0800',
            };
          case 'jira.openInEditorTab':
            return { path: '/workspace/.orca/jira-views/MIUI-4021.xiaomi-jira' };
          case 'jira.getEditorContext': {
            const parsed = typeof params.content === 'string' ? JSON.parse(params.content) : params.content;
            if (parsed.jiraUrl !== 'https://jira.example.com') {
              throw new Error('Invalid or foreign Jira view');
            }
            return {
              schema: 'xiaomi-jira/v1',
              issueKey: 'MIUI-4021',
              jiraUrl: 'https://jira.example.com',
            };
          }
          case 'attachment.download':
            if (params.attachmentId === 'att-zip' && !params.confirmed) {
              throw new Error('ATTACHMENT_CONFIRM_REQUIRED');
            }
            return {
              id: `dl-${params.attachmentId}`,
              issueKey: params.issueKey,
              path: `/cache/${params.attachmentId}`,
              filename: params.attachmentId === 'att-zip' ? 'bugreport-big.zip' : 'last_kmsg.log',
              bytes: params.attachmentId === 'att-zip' ? 32 * 1024 * 1024 : 128 * 1024,
              sha256: 'deadbeef',
            };
          case 'attachment.saveAs':
            return { path: params.destination };
          case 'bots.list':
            return [
              { name: 'bsp-power-bot', specialty: '充电与 PMIC 内核电源诊断' },
              { name: 'audio-hal-bot', description: '音频通路与 DSP 崩溃排查' },
            ];
          case 'bots.analyzeIssue':
            return {
              id: 'job-99',
              issueKey: params.issueKey,
              botName: params.botName,
              state: 'running',
              createdAt: '2026-12-10T18:01:00.000Z',
              updatedAt: '2026-12-10T18:01:00.000Z',
              messageId: 'msg-99',
              chatId: 'chat-99',
            };
          case 'bots.getJob':
            return {
              id: params.jobId,
              issueKey: 'MIUI-4021',
              botName: 'bsp-power-bot',
              state: 'completed',
              createdAt: '2026-12-10T18:01:00.000Z',
              updatedAt: '2026-12-10T18:02:00.000Z',
              chatId: 'chat-99',
              result: '定位到 pm8550b_charger 驱动在高压切换时死锁。',
            };
          case 'bots.listJobs':
            return [];
          case 'bots.openChat':
            return { ok: true };
          default:
            throw new Error(`Unhandled mock method: ${method}`);
        }
      },
      on(event, handler) {
        eventHandlers.set(event, handler);
        return { dispose() { eventHandlers.delete(event); } };
      },
    },
    settings: {
      async get() {
        return {
          jiraUrl: 'https://jira.example.com',
          casUrl: 'https://cas.example.com',
          authMode: 'cas_and_pat',
          casAppId: 'jira-prod',
          casUsername: 'qa-bot@example.com',
          defaultJql: 'assignee = currentUser() ORDER BY updated DESC',
          proxyUrl: '',
          attachmentAutoConfirmMb: 20,
        };
      },
    },
    document: {
      async get() {
        return {
          version: 1,
          content: {
            kind: 'text',
            text: JSON.stringify({
              schema: 'xiaomi-jira/v1',
              issueKey: 'MIUI-4021',
              jiraUrl: 'https://jira.example.com',
            }),
          },
        };
      },
    },
    shell: {
      async openExternal() {
        return { opened: true };
      },
    },
  };

  return {
    host,
    bridge: createOrcaBridge(host),
    rpcCalls,
    emitEvent(event, payload) {
      eventHandlers.get(event)?.(payload);
    },
  };
}

test('Auth workflow: incremental credential saving without echoing secrets, diagnostics, session expiry, and clearing', async () => {
  let failTestOnce = false;
  const mock = createMockHost({
    onRequest(method) {
      if (method === 'auth.testConnection' && failTestOnce) {
        failTestOnce = false;
        throw new Error('Jira returned a login page or non-JSON response');
      }
      return undefined;
    },
  });

  const store = createJiraStore({ bridge: mock.bridge, mode: 'panel' });
  await store.bootstrap();

  assert.equal(store.state.connectionState, 'unconfigured');
  assert.equal(store.state.authStatus.persistence, 'memory');

  // Empty credential save rejected locally without calling RPC
  await store.saveCredentials({ patToken: '   ', casPassword: '', casAppKey: '' });
  assert.equal(store.state.diagnostic.kind, 'error');

  // Partial save sends ONLY non-empty fields and never stores secrets in state
  await store.saveCredentials({ patToken: 'secret-pat', casPassword: '', casAppKey: '' });
  const saveCall1 = mock.rpcCalls.find(([m]) => m === 'auth.saveCredentials');
  assert.deepEqual(saveCall1[1], { patToken: 'secret-pat' });
  assert.equal(JSON.stringify(store.state).includes('secret-pat'), false);

  await store.saveCredentials({ casPassword: 'secret-cas-password', casAppKey: 'app-key-01' });
  assert.equal(store.state.authStatus.configured, true);

  // Session expired diagnostic when CAS returns HTML login page
  failTestOnce = true;
  await store.testConnection();
  assert.equal(store.state.connectionState, 'expired');
  assert.equal(store.state.diagnostic.kind, 'error');
  assert.match(store.state.diagnostic.details, /CAS/);

  // Successful connection test transitions to 'connected' with username
  await store.testConnection();
  assert.equal(store.state.connectionState, 'connected');
  assert.equal(store.state.connectedUser.displayName, 'LinDoo');
  assert.equal(store.state.diagnostic.kind, 'ok');

  // Clear credentials wipes everything back to unconfigured
  await store.clearCredentials();
  assert.equal(store.state.connectionState, 'unconfigured');
  assert.equal(store.state.connectedUser, null);
  store.dispose();
});

test('List presets, pagination, scroll preservation, Bot analysis with attachment download & live updates, and comment posting', async () => {
  const mock = createMockHost({
    initialAuthStatus: {
      configured: true,
      hasPatToken: true,
      hasCasPassword: true,
      hasCasAppKey: true,
      persistence: 'encrypted',
    },
  });

  const store = createJiraStore({ bridge: mock.bridge, mode: 'panel' });
  await store.bootstrap();

  assert.equal(store.state.issues.length, 1);
  assert.equal(store.state.total, 45);

  // Switch preset chip & paginate
  await store.selectPreset('reported_by_me');
  assert.equal(store.state.activePreset, 'reported_by_me');
  assert.match(store.state.jql, /reporter = currentUser\(\)/);

  await store.nextPage();
  assert.equal(store.state.startAt, 20);
  await store.prevPage();
  assert.equal(store.state.startAt, 0);
  await store.setMaxResults(10);
  assert.equal(store.state.maxResults, 10);

  // Enter detail view preserving list scroll position
  await store.openIssue('MIUI-4021', { scrollTop: 288 });
  assert.equal(store.state.view, 'detail');
  assert.equal(store.state.listScrollTop, 288);

  // Auto-selected `.log` and `.zip`, but NOT `.png`
  assert.deepEqual(store.state.selectedAttachmentIds, ['att-log', 'att-zip']);

  // Live attachment download progress
  mock.emitEvent('attachment:progress', {
    downloadId: 'dl-att-log',
    issueKey: 'MIUI-4021',
    attachmentId: 'att-log',
    bytes: 65536,
    total: 131072,
    state: 'downloading',
  });
  assert.equal(store.state.attachmentProgress['att-log'].bytes, 65536);

  // Submitting Bot Analysis with un-confirmed 32MB `att-zip` triggers large-file confirmation modal
  store.setBotInstruction('请重点排查充电 PMIC panic 原因');
  store.setBotMode('handoff');
  const blockedByConfirm = await store.submitBotAnalysis();
  assert.equal(blockedByConfirm, null);
  assert.equal(store.state.confirmDialog?.attachment.id, 'att-zip');
  assert.equal(store.state.confirmDialog?.afterConfirm, 'botAnalyze');

  // Confirming large attachment downloads both attachments and invokes `bots.analyzeIssue`
  const job = await store.confirmLargeAttachmentDownload();
  assert.equal(job.id, 'job-99');
  assert.equal(job.state, 'running');

  const analyzeCall = mock.rpcCalls.find(([m]) => m === 'bots.analyzeIssue');
  assert.deepEqual(analyzeCall[1], {
    issueKey: 'MIUI-4021',
    botName: 'bsp-power-bot',
    type: 'handoff',
    question: '请重点排查充电 PMIC panic 原因',
    attachmentIds: ['dl-att-log', 'dl-att-zip'],
  });

  // Live `bot:jobUpdated` completes job and exposes inline result
  mock.emitEvent('bot:jobUpdated', {
    ...job,
    state: 'completed',
    result: '根因：vbus 电压跌落触发 watchdog bark。建议调整 voter 阈值。',
  });
  assert.equal(store.state.botJobs[0].state, 'completed');

  // Fill comment box from Bot result (human-in-the-loop before posting to Jira)
  const filled = store.fillCommentFromJob('job-99');
  assert.equal(filled, true);
  assert.match(store.state.commentDraft, /bsp-power-bot 分析结论/);
  assert.match(store.state.commentDraft, /vbus 电压跌落/);

  // Publish comment to Jira
  const comment = await store.submitComment();
  assert.equal(comment.id, 'c-2');
  assert.equal(store.state.commentDraft, '');
  assert.equal(store.state.issue.fields.comment.comments.length, 2);

  // Open Bot chat & Open in Editor Tab & SaveAs
  await store.openBotChat('job-99');
  assert.ok(mock.rpcCalls.some(([m, p]) => m === 'bots.openChat' && p.jobId === 'job-99'));

  await store.openInEditorTab();
  assert.ok(mock.rpcCalls.some(([m, p]) => m === 'jira.openInEditorTab' && p.issueKey === 'MIUI-4021'));

  store.openSaveAsDialog('att-log');
  const invalidSave = await store.confirmSaveAs('relative/path.log');
  assert.equal(invalidSave, null);
  assert.match(store.state.saveAsDialog.error, /绝对目标路径/);

  const validSave = await store.confirmSaveAs('/tmp/exported_kmsg.log');
  assert.equal(validSave.path, '/tmp/exported_kmsg.log');

  // Back to list keeps filter & scrollTop intact
  store.backToList();
  assert.equal(store.state.view, 'list');
  assert.equal(store.state.listScrollTop, 288);
  assert.equal(store.state.activePreset, 'reported_by_me');
  store.dispose();
});

test('Custom Editor mode resolves orca.document.get() -> jira.getEditorContext -> jira.getIssue', async () => {
  const mock = createMockHost({
    initialAuthStatus: {
      configured: true,
      hasPatToken: true,
      hasCasPassword: true,
      hasCasAppKey: true,
      persistence: 'encrypted',
    },
  });

  const store = createJiraStore({ bridge: mock.bridge, mode: 'editor' });
  await store.bootstrap();

  assert.equal(store.state.view, 'detail');
  assert.equal(store.state.editorContext?.issueKey, 'MIUI-4021');
  assert.equal(store.state.issue?.key, 'MIUI-4021');
  assert.ok(mock.rpcCalls.some(([m]) => m === 'jira.getEditorContext'));
  assert.ok(mock.rpcCalls.some(([m, p]) => m === 'jira.getIssue' && p.issueKey === 'MIUI-4021'));

  // Updating pointer file to a foreign jiraUrl clears stale issue so wrong issue is never rendered
  await store.loadEditorDocument({
    version: 2,
    content: {
      kind: 'text',
      text: JSON.stringify({
        schema: 'xiaomi-jira/v1',
        issueKey: 'MIUI-4021',
        jiraUrl: 'https://other.example.com',
      }),
    },
  });
  assert.equal(store.state.issue, null);
  assert.match(store.state.detailError, /Invalid or foreign Jira view/);
  store.dispose();
});
