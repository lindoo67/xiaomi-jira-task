import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrcaBridge } from '../../src/ui/rpc.js';
import { createJiraStore } from '../../src/ui/store.js';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeIssue(key, summary, comments = [], attachments = []) {
  return {
    id: key,
    key,
    fields: {
      summary,
      description: `Description for ${key}`,
      status: { name: 'In Progress' },
      attachment: attachments,
      comment: { comments: [...comments] },
    },
  };
}

test('Comment submission race: switching from Issue A to Issue B while addComment(A) is in flight never pollutes B or clears B draft', async () => {
  const addCommentDeferredA = createDeferred();
  const issueA = makeIssue('BUG-101', 'Issue A', [
    { id: 'ca-0', body: 'Existing A comment', author: { displayName: 'QA Bot' } },
  ]);
  const issueB = makeIssue('BUG-202', 'Issue B', [
    { id: 'cb-0', body: 'Existing B comment', author: { displayName: 'Dev Bot' } },
  ]);

  const host = {
    plugin: {
      async request(method, params) {
        if (method === 'auth.getStatus') {
          return {
            configured: true,
            hasPatToken: true,
            hasCasPassword: true,
            hasCasAppKey: true,
            persistence: 'encrypted',
            authMode: 'cas_and_pat',
          };
        }
        if (method === 'jira.searchIssues') {
          return {
            issues: [structuredClone(issueA), structuredClone(issueB)],
            startAt: 0,
            maxResults: 20,
            total: 2,
          };
        }
        if (method === 'jira.getIssue') {
          return structuredClone(params.issueKey === 'BUG-101' ? issueA : issueB);
        }
        if (method === 'jira.addComment') {
          if (params.issueKey === 'BUG-101') {
            return addCommentDeferredA.promise;
          }
          return { id: 'cb-1', body: params.body, author: { displayName: 'QA Bot' } };
        }
        if (method === 'bots.list') return [{ name: 'log-analyst' }];
        if (method === 'bots.listJobs') return [];
        throw new Error(`Unexpected RPC: ${method}`);
      },
      on() {
        return { dispose() {} };
      },
    },
    settings: { async get() { return { jiraUrl: 'https://jira.example.com' }; } },
  };

  const store = createJiraStore({ bridge: createOrcaBridge(host), mode: 'panel' });
  await store.bootstrap();

  // 1. Open Issue A and submit a comment (in flight)
  await store.openIssue('BUG-101');
  store.setCommentDraft('Root cause note for Issue A');
  const pendingSubmitA = store.submitComment();
  assert.equal(store.state.commentSubmitting, true);

  // 2. Navigate to Issue B BEFORE Issue A's addComment resolves
  await store.openIssue('BUG-202');
  assert.equal(store.state.activeIssueKey, 'BUG-202');
  assert.equal(store.state.issue.key, 'BUG-202');
  // Issue B must NOT be locked by Issue A's in-flight comment submission
  assert.equal(store.state.commentSubmitting, false);
  assert.equal(store.state.commentDraft, '');

  // Type a draft on Issue B while Issue A's addComment is still pending
  store.setCommentDraft('Work-in-progress draft for Issue B');

  // 3. Resolve Issue A's addComment now
  addCommentDeferredA.resolve({
    id: 'ca-1',
    body: 'Root cause note for Issue A',
    author: { displayName: 'QA Bot' },
  });
  await pendingSubmitA;

  // Issue B's comments and draft MUST remain completely intact
  assert.equal(store.state.activeIssueKey, 'BUG-202');
  assert.equal(store.state.issue.key, 'BUG-202');
  assert.equal(store.state.commentDraft, 'Work-in-progress draft for Issue B');
  assert.deepEqual(
    store.state.issue.fields.comment.comments.map((c) => c.id),
    ['cb-0'],
  );

  // Cached list entry for Issue A received the new comment, while Issue B in list did not
  const cachedA = store.state.issues.find((i) => i.key === 'BUG-101');
  assert.deepEqual(
    cachedA.fields.comment.comments.map((c) => c.id),
    ['ca-0', 'ca-1'],
  );

  // Switching back to Issue A shows its draft was cleared; returning to Issue B preserves B's draft
  await store.openIssue('BUG-101');
  assert.equal(store.state.commentDraft, '');
  await store.openIssue('BUG-202');
  assert.equal(store.state.commentDraft, 'Work-in-progress draft for Issue B');

  store.dispose();
});

test('Out-of-order getIssue, Bot analyzeIssue, attachment download/progress, and bot:jobUpdated never cross-contaminate issues', async () => {
  const getIssueSlowA = createDeferred();
  const downloadAttA = createDeferred();
  const analyzeIssueA = createDeferred();
  const lateConfirmAttA = createDeferred();
  const analyzePayloads = [];
  const listeners = new Map();

  const issueA = makeIssue(
    'BUG-101',
    'Issue A',
    [],
    [
      { id: 'att-a-log', filename: 'a_kernel.log', size: 1024, mimeType: 'text/plain', content: 'https://jira.example.com/a1' },
      { id: 'att-a-big', filename: 'a_screen.png', size: 1024, mimeType: 'image/png', content: 'https://jira.example.com/a2' },
    ],
  );
  const issueB = makeIssue(
    'BUG-202',
    'Issue B',
    [],
    [
      { id: 'att-b-log', filename: 'b_audio.log', size: 2048, mimeType: 'text/plain', content: 'https://jira.example.com/b1' },
    ],
  );

  let blockFirstGetA = true;
  const host = {
    plugin: {
      async request(method, params) {
        if (method === 'auth.getStatus') {
          return {
            configured: true,
            hasPatToken: true,
            hasCasPassword: true,
            hasCasAppKey: true,
            persistence: 'encrypted',
            authMode: 'cas_and_pat',
          };
        }
        if (method === 'jira.searchIssues') {
          return { issues: [issueA, issueB], startAt: 0, maxResults: 20, total: 2 };
        }
        if (method === 'jira.getIssue') {
          if (params.issueKey === 'BUG-101' && blockFirstGetA) {
            blockFirstGetA = false;
            return getIssueSlowA.promise;
          }
          return structuredClone(params.issueKey === 'BUG-101' ? issueA : issueB);
        }
        if (method === 'attachment.download') {
          if (params.attachmentId === 'att-a-log') return downloadAttA.promise;
          if (params.attachmentId === 'att-a-big') return lateConfirmAttA.promise;
          return {
            id: `dl-${params.attachmentId}`,
            issueKey: params.issueKey,
            path: `/cache/${params.attachmentId}`,
            filename: 'b_audio.log',
            bytes: 2048,
            sha256: 'beef1234',
          };
        }
        if (method === 'bots.list') {
          return [{ name: 'log-analyst' }, { name: 'crash-reviewer' }];
        }
        if (method === 'bots.listJobs') return [];
        if (method === 'bots.analyzeIssue') {
          analyzePayloads.push(params);
          if (params.issueKey === 'BUG-101') return analyzeIssueA.promise;
          return {
            id: 'job-b',
            issueKey: 'BUG-202',
            botName: params.botName,
            state: 'running',
            createdAt: '2026-12-10T18:10:00Z',
            updatedAt: '2026-12-10T18:10:00Z',
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
      on(event, fn) {
        listeners.set(event, fn);
        return { dispose() { listeners.delete(event); } };
      },
    },
    settings: { async get() { return { jiraUrl: 'https://jira.example.com' }; } },
  };

  const store = createJiraStore({ bridge: createOrcaBridge(host), mode: 'panel' });
  await store.bootstrap();

  // 1. Out-of-order openIssue: start slow BUG-101, then immediately open fast BUG-202
  const slowOpenA = store.openIssue('BUG-101');
  await store.openIssue('BUG-202');
  assert.equal(store.state.issue.key, 'BUG-202');

  getIssueSlowA.resolve(structuredClone(issueA));
  await slowOpenA;
  // Stale BUG-101 response must NOT overwrite BUG-202
  assert.equal(store.state.activeIssueKey, 'BUG-202');
  assert.equal(store.state.issue.key, 'BUG-202');

  // 2. Open BUG-101 normally, initiate Bot Analysis + direct large attachment download, then switch to BUG-202
  await store.openIssue('BUG-101');
  store.setBotInstruction('Check PMIC panic on A');
  const pendingBotA = store.submitBotAnalysis();
  const pendingBigDlA = store.downloadAttachment('att-a-big');
  assert.equal(store.state.botSubmitting, true);

  // Switch to BUG-202 while BUG-101's attachment download & Bot analysis are in flight
  await store.openIssue('BUG-202');
  assert.equal(store.state.botSubmitting, false);
  assert.equal(store.state.botInstruction, '');
  store.setBotInstruction('Check Audio underrun on B');
  store.setSelectedBot('crash-reviewer');

  // Emit progress for BUG-101 while viewing BUG-202 -> must not leak into BUG-202 attachmentProgress
  listeners.get('attachment:progress')({
    downloadId: 'dl-a',
    issueKey: 'BUG-101',
    attachmentId: 'att-a-log',
    bytes: 512,
    total: 1024,
    state: 'downloading',
  });
  assert.equal(store.state.attachmentProgress['att-a-log'], undefined);

  // Late ATTACHMENT_CONFIRM_REQUIRED from BUG-101 must NOT pop up confirm modal on BUG-202
  lateConfirmAttA.reject(new Error('ATTACHMENT_CONFIRM_REQUIRED'));
  await pendingBigDlA;
  assert.equal(store.state.confirmDialog, null);

  // Finish BUG-101's attachment download -> triggers analyzeIssue(BUG-101) using BUG-101's captured snapshot!
  downloadAttA.resolve({
    id: 'dl-att-a-log',
    issueKey: 'BUG-101',
    path: '/cache/a_kernel.log',
    filename: 'a_kernel.log',
    bytes: 1024,
    sha256: 'cafe1234',
  });
  await new Promise((r) => setTimeout(r, 5));

  assert.equal(analyzePayloads.length, 1);
  assert.deepEqual(analyzePayloads[0], {
    issueKey: 'BUG-101',
    botName: 'log-analyst',
    type: 'question',
    question: 'Check PMIC panic on A',
    attachmentIds: ['dl-att-a-log'],
  });

  // Resolve analyzeIssue(BUG-101) and emit bot:jobUpdated for BUG-101 while still on BUG-202
  analyzeIssueA.resolve({
    id: 'job-a',
    issueKey: 'BUG-101',
    botName: 'log-analyst',
    state: 'running',
    createdAt: '2026-12-10T18:09:00Z',
    updatedAt: '2026-12-10T18:09:00Z',
  });
  await pendingBotA;

  listeners.get('bot:jobUpdated')({
    id: 'job-a',
    issueKey: 'BUG-101',
    botName: 'log-analyst',
    state: 'completed',
    result: 'Result for A',
    createdAt: '2026-12-10T18:09:00Z',
    updatedAt: '2026-12-10T18:09:30Z',
  });

  // BUG-202's botJobs and activeJobId MUST remain completely untouched!
  assert.equal(store.state.activeIssueKey, 'BUG-202');
  assert.deepEqual(store.state.botJobs, []);
  assert.equal(store.state.activeJobId, '');

  store.dispose();
});

test('Custom Editor race: late getIssue from previous pointer document cannot overwrite subsequent invalid pointer error state', async () => {
  const slowGetIssue = createDeferred();
  const host = {
    plugin: {
      async request(method, params) {
        if (method === 'auth.getStatus') {
          return {
            configured: true,
            hasPatToken: true,
            hasCasPassword: true,
            hasCasAppKey: true,
            persistence: 'encrypted',
            authMode: 'cas_and_pat',
          };
        }
        if (method === 'jira.getEditorContext') {
          const data = JSON.parse(params.content);
          if (data.jiraUrl !== 'https://jira.example.com') {
            throw new Error('Invalid or foreign Jira view');
          }
          return data;
        }
        if (method === 'jira.getIssue') return slowGetIssue.promise;
        if (method === 'bots.list') return [];
        if (method === 'bots.listJobs') return [];
        throw new Error(`Unexpected RPC: ${method}`);
      },
      on() {
        return { dispose() {} };
      },
    },
    settings: { async get() { return { jiraUrl: 'https://jira.example.com' }; } },
    document: {
      async get() {
        return {
          version: 1,
          content: {
            kind: 'text',
            text: JSON.stringify({
              schema: 'xiaomi-jira/v1',
              issueKey: 'BUG-101',
              jiraUrl: 'https://jira.example.com',
            }),
          },
        };
      },
    },
  };

  const store = createJiraStore({ bridge: createOrcaBridge(host), mode: 'editor' });
  const bootPromise = store.bootstrap();
  await new Promise((r) => setTimeout(r, 10));

  // While BUG-101 getIssue is still pending, document changes to a foreign jiraUrl
  await store.loadEditorDocument({
    version: 2,
    content: {
      kind: 'text',
      text: JSON.stringify({
        schema: 'xiaomi-jira/v1',
        issueKey: 'BUG-101',
        jiraUrl: 'https://foreign.example.com',
      }),
    },
  });
  assert.equal(store.state.issue, null);
  assert.match(store.state.detailError, /Invalid or foreign Jira view/);

  // Now the slow getIssue from version 1 resolves — must be ignored!
  slowGetIssue.resolve(makeIssue('BUG-101', 'Stale Issue'));
  await bootPromise;

  assert.equal(store.state.issue, null);
  assert.equal(store.state.activeIssueKey, '');
  assert.match(store.state.detailError, /Invalid or foreign Jira view/);
  store.dispose();
});
