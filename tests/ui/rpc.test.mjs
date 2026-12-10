import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RPC_EVENTS,
  RPC_METHODS,
  createOrcaBridge,
  extractDocumentContent,
} from '../../src/ui/rpc.js';

test('RPC_METHODS and RPC_EVENTS strictly align with contracts.ts', () => {
  assert.deepEqual(RPC_METHODS, [
    'auth.getStatus',
    'auth.saveCredentials',
    'auth.testConnection',
    'auth.clearCredentials',
    'jira.searchIssues',
    'jira.getIssue',
    'jira.addComment',
    'workspace.listWorkspaces',
    'workspace.getEditorPreferences',
    'workspace.setEditorPreferences',
    'jira.openInEditorTab',
    'jira.getEditorContext',
    'attachment.download',
    'attachment.saveAs',
    'bots.list',
    'bots.analyzeIssue',
    'bots.getJob',
    'bots.listJobs',
    'bots.openChat',
  ]);
  assert.deepEqual(RPC_EVENTS, ['attachment:progress', 'bot:jobUpdated']);
});

test('createOrcaBridge invokes all RPC endpoints with contract-compliant payloads', async () => {
  const calls = [];
  const listeners = new Map();
  const openedExternal = [];

  const fakeOrca = {
    plugin: {
      async request(method, params) {
        calls.push([method, params]);
        return { ok: true, method };
      },
      on(event, handler) {
        listeners.set(event, handler);
        return {
          dispose() {
            listeners.delete(event);
          },
        };
      },
    },
    settings: {
      async get() {
        return { jiraUrl: 'https://jira.example.com', authMode: 'cas_and_pat' };
      },
    },
    document: {
      async get() {
        return {
          version: 1,
          content: {
            kind: 'text',
            text: '{"schema":"xiaomi-jira/v1","issueKey":"BUG-100","jiraUrl":"https://jira.example.com"}',
          },
        };
      },
    },
    shell: {
      async openExternal(url) {
        openedExternal.push(url);
        return { opened: true };
      },
    },
  };

  const bridge = createOrcaBridge(fakeOrca);

  await bridge.getAuthStatus();
  await bridge.saveCredentials({ patToken: 'pat-123' });
  await bridge.testConnection();
  await bridge.clearCredentials();
  await bridge.searchIssues({ jql: 'project = MIUI', startAt: 0, maxResults: 20 });
  await bridge.getIssue('MIUI-100');
  await bridge.addComment('MIUI-100', 'Root cause confirmed');
  await bridge.listWorkspaces();
  await bridge.getEditorPreferences();
  await bridge.setEditorPreferences({ defaultEditorWorkspace: '/data/jira', clickIssueOpensEditor: false });
  await bridge.openInEditorTab('MIUI-100');
  await bridge.openInEditorTab({ issueKey: 'MIUI-100', workspaceTarget: 'workspace:local' });
  await bridge.openInEditorTab('MIUI-100', '/data/jira');
  await bridge.getEditorContext('{"schema":"xiaomi-jira/v1"}');
  await bridge.downloadAttachment('MIUI-100', 'att-1', true);
  await bridge.saveAttachmentAs('dl-1', '/tmp/crash.log');
  await bridge.listBots();
  await bridge.analyzeIssueWithBot({
    issueKey: 'MIUI-100',
    botName: 'kernel-bot',
    question: 'Check panic',
    type: 'handoff',
    attachmentIds: ['dl-1'],
  });
  await bridge.getBotJob('job-1');
  await bridge.listBotJobs('MIUI-100');
  await bridge.openBotChat('job-1');

  assert.deepEqual(calls, [
    ['auth.getStatus', undefined],
    ['auth.saveCredentials', { patToken: 'pat-123' }],
    ['auth.testConnection', undefined],
    ['auth.clearCredentials', undefined],
    ['jira.searchIssues', { jql: 'project = MIUI', startAt: 0, maxResults: 20 }],
    ['jira.getIssue', { issueKey: 'MIUI-100' }],
    ['jira.addComment', { issueKey: 'MIUI-100', body: 'Root cause confirmed' }],
    ['workspace.listWorkspaces', undefined],
    ['workspace.getEditorPreferences', undefined],
    ['workspace.setEditorPreferences', { defaultEditorWorkspace: '/data/jira', clickIssueOpensEditor: false }],
    ['jira.openInEditorTab', { issueKey: 'MIUI-100' }],
    ['jira.openInEditorTab', { issueKey: 'MIUI-100', workspaceTarget: 'workspace:local' }],
    ['jira.openInEditorTab', { issueKey: 'MIUI-100', workspaceTarget: '/data/jira' }],
    ['jira.getEditorContext', { content: '{"schema":"xiaomi-jira/v1"}' }],
    ['attachment.download', { issueKey: 'MIUI-100', attachmentId: 'att-1', confirmed: true }],
    ['attachment.saveAs', { downloadId: 'dl-1', destination: '/tmp/crash.log' }],
    ['bots.list', undefined],
    [
      'bots.analyzeIssue',
      {
        issueKey: 'MIUI-100',
        botName: 'kernel-bot',
        question: 'Check panic',
        type: 'handoff',
        attachmentIds: ['dl-1'],
      },
    ],
    ['bots.getJob', { jobId: 'job-1' }],
    ['bots.listJobs', { issueKey: 'MIUI-100' }],
    ['bots.openChat', { jobId: 'job-1' }],
  ]);

  // Verify event subscriptions and disposal
  let receivedProgress = null;
  let receivedJob = null;
  const sub1 = bridge.onAttachmentProgress((p) => { receivedProgress = p; });
  const sub2 = bridge.onBotJobUpdated((j) => { receivedJob = j; });

  listeners.get('attachment:progress')({ attachmentId: 'att-1', bytes: 512, state: 'downloading' });
  listeners.get('bot:jobUpdated')({ id: 'job-1', state: 'completed', result: 'Fixed' });
  assert.equal(receivedProgress.bytes, 512);
  assert.equal(receivedJob.result, 'Fixed');

  sub1.dispose();
  sub2.dispose();
  assert.equal(listeners.size, 0);

  // Rejects unknown RPC methods and unsafe external links
  await assert.rejects(() => bridge.request('unknown.method', {}), /Unsupported RPC method/);
  await assert.rejects(() => bridge.openExternal('javascript:alert(1)'), /不安全/);
  await bridge.openExternal('https://jira.example.com/browse/BUG-100');
  assert.deepEqual(openedExternal, ['https://jira.example.com/browse/BUG-100']);
});

test('extractDocumentContent supports all Orca Custom Editor document snapshot shapes', () => {
  const jsonText = '{"schema":"xiaomi-jira/v1","issueKey":"MIUI-77","jiraUrl":"https://jira.example.com"}';
  assert.equal(
    extractDocumentContent({ version: 3, content: { kind: 'text', text: jsonText } }),
    jsonText,
  );
  assert.equal(extractDocumentContent({ content: jsonText }), jsonText);
  assert.equal(extractDocumentContent({ text: jsonText }), jsonText);
  assert.equal(extractDocumentContent(jsonText), jsonText);
  assert.deepEqual(
    extractDocumentContent({ schema: 'xiaomi-jira/v1', issueKey: 'MIUI-77', jiraUrl: 'https://jira.example.com' }),
    { schema: 'xiaomi-jira/v1', issueKey: 'MIUI-77', jiraUrl: 'https://jira.example.com' },
  );
  assert.equal(extractDocumentContent(null), null);
});
