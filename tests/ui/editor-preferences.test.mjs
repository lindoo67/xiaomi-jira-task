import test from 'node:test';
import assert from 'node:assert/strict';
import { createJiraStore } from '../../src/ui/store.js';
import { createOrcaBridge } from '../../src/ui/rpc.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function setup({ preferences = {}, handlers = {}, mode = 'panel' } = {}) {
  const calls = [];
  const openSignals = [];
  let saved = { defaultEditorWorkspace: '', clickIssueOpensEditor: true, ...preferences };
  const bridge = createOrcaBridge({
    settings: { get: async () => ({}) },
    plugin: {
      on: () => ({ dispose() {} }),
      async request(method, params, options) {
        calls.push([method, params]);
        if (method === 'jira.openInEditorTab') openSignals.push(options?.signal);
        if (handlers[method]) return handlers[method](params, options);
        switch (method) {
          case 'workspace.getEditorPreferences': return { ...saved };
          case 'workspace.setEditorPreferences': saved = { ...saved, ...params }; return { ...saved };
          case 'workspace.listWorkspaces': return { workspaces: [{ id: 'local-one', name: 'One', path: '/data/one', isActive: true }] };
          case 'auth.getStatus': return { configured: false };
          case 'jira.getIssue': return { key: params.issueKey, fields: {} };
          case 'jira.openInEditorTab': return { ok: true, workspacePath: '/data' };
          case 'bots.list': case 'bots.listJobs': return [];
          default: throw new Error(`Unexpected method ${method}`);
        }
      },
    },
  });
  return { store: createJiraStore({ bridge, mode }), calls, openSignals };
}

test('workspace preferences load and save workspace IDs, custom paths and follow-current; unsaved switch does not change behavior', async () => {
  const { store, calls } = setup({ preferences: { defaultEditorWorkspace: 'local-one', clickIssueOpensEditor: false } });
  await store.bootstrap();
  assert.equal(store.state.workspaces[0].isActive, true);
  assert.equal(store.state.editorPreferenceDraft.workspaceSelection, 'local-one');
  store.updateEditorPreferenceDraft({ workspaceSelection: '__custom__', customPath: '/data/jira-views', clickIssueOpensEditor: true });
  await store.openIssue('MIUI-1');
  assert.equal(calls.filter(([m]) => m === 'jira.openInEditorTab').length, 0);
  await store.saveEditorPreferences();
  assert.deepEqual(store.state.editorPreferences, { defaultEditorWorkspace: '/data/jira-views', clickIssueOpensEditor: true });
  assert.equal(store.state.editorPreferenceDraft.workspaceSelection, '__custom__');
  store.updateEditorPreferenceDraft({ workspaceSelection: 'local-one' });
  await store.saveEditorPreferences();
  store.updateEditorPreferenceDraft({ workspaceSelection: '' });
  await store.saveEditorPreferences();
  assert.deepEqual(calls.filter(([m]) => m === 'workspace.setEditorPreferences').map(([, p]) => p.defaultEditorWorkspace), ['/data/jira-views', 'local-one', '']);
  store.dispose();
});

test('invalid custom directory and save errors preserve previously saved preferences', async () => {
  const { store, calls } = setup({ handlers: { 'workspace.setEditorPreferences': () => { throw new Error('write failed'); } } });
  await store.bootstrap();
  store.updateEditorPreferenceDraft({ workspaceSelection: '__custom__', customPath: 'relative/path', clickIssueOpensEditor: false });
  assert.equal(await store.saveEditorPreferences(), null);
  assert.match(store.state.editorPreferencesError, /绝对路径/);
  assert.equal(calls.filter(([m]) => m === 'workspace.setEditorPreferences').length, 0);
  store.updateEditorPreferenceDraft({ customPath: '/data/jira' });
  await store.saveEditorPreferences();
  assert.equal(store.state.editorPreferencesError, 'write failed');
  assert.equal(store.state.editorPreferences.clickIssueOpensEditor, true);
  assert.equal(store.state.editorPreferencesSaving, false);
  store.dispose();
});

test('preference/list failure does not prevent bootstrap or sidebar details; dirty draft survives late reads', async () => {
  const pending = deferred();
  const { store } = setup({ handlers: {
    'workspace.getEditorPreferences': () => pending.promise,
    'workspace.listWorkspaces': () => { throw new Error('unavailable'); },
  } });
  const bootstrap = store.bootstrap();
  store.updateEditorPreferenceDraft({ workspaceSelection: '__custom__', customPath: '/draft' });
  pending.resolve({ defaultEditorWorkspace: 'local-one', clickIssueOpensEditor: false });
  await bootstrap;
  assert.equal(store.state.editorPreferenceDraft.customPath, '/draft');
  assert.match(store.state.workspacesError, /读取失败/);
  assert.equal(store.state.editorPreferences.clickIssueOpensEditor, false);
  store.dispose();
  const failed = setup({ handlers: { 'workspace.getEditorPreferences': () => { throw new Error('unavailable'); } } }).store;
  await failed.bootstrap();
  assert.equal(failed.state.initialized, true);
  assert.match(failed.state.editorPreferencesError, /读取/);
  await failed.openIssue('MIUI-1');
  assert.equal(failed.state.issue.key, 'MIUI-1');
  failed.dispose();
});

test('panel row opens Editor concurrently with details and silent missing-workspace failure; explicit button reports error', async () => {
  const detail = deferred();
  const opening = deferred();
  const { store, calls } = setup({ handlers: {
    'jira.getIssue': () => detail.promise,
    'jira.openInEditorTab': () => opening.promise,
  } });
  await store.bootstrap();
  const request = store.openIssue('MIUI-1');
  await Promise.resolve();
  assert.deepEqual(calls.find(([m]) => m === 'jira.openInEditorTab'), ['jira.openInEditorTab', { issueKey: 'MIUI-1' }]);
  assert.equal(store.state.detailLoading, true);
  opening.reject(new Error('No default or active workspace'));
  detail.resolve({ key: 'MIUI-1', fields: {} });
  await request;
  assert.equal(store.state.toast, null);
  assert.equal(store.state.detailError, '');
  assert.equal(store.state.issue.key, 'MIUI-1');
  await store.openInEditorTab();
  assert.equal(store.state.toast.kind, 'error');
  assert.match(store.state.toast.message, /No default or active workspace/);
  store.dispose();
});

test('switch off and Editor mode never auto-open; reloading current detail never auto-opens', async () => {
  for (const options of [{ preferences: { clickIssueOpensEditor: false } }, { mode: 'editor' }]) {
    const { store, calls } = setup(options);
    await store.loadEditorPreferences();
    await store.openIssue('MIUI-1');
    assert.equal(calls.some(([m]) => m === 'jira.openInEditorTab'), false);
    store.dispose();
  }
  const { store, calls } = setup();
  await store.openIssue('MIUI-1');
  await store.openIssue('MIUI-1');
  assert.equal(calls.filter(([m]) => m === 'jira.openInEditorTab').length, 1);
  store.dispose();
});

test('rapid row changes isolate background opens, detail results and explicit open errors by issue key', async () => {
  const detailsA = deferred();
  const openA = deferred();
  const { store, calls } = setup({ handlers: {
    'jira.getIssue': ({ issueKey }) => issueKey === 'MIUI-1' ? detailsA.promise : { key: issueKey, fields: {} },
    'jira.openInEditorTab': ({ issueKey }) => issueKey === 'MIUI-1' ? openA.promise : { ok: true },
  } });
  const requestA = store.openIssue('MIUI-1');
  const explicitA = store.openInEditorTab();
  await store.openIssue('MIUI-2');
  detailsA.resolve({ key: 'MIUI-1', fields: {} });
  openA.reject(new Error('A failed late'));
  await Promise.all([requestA, explicitA]);
  assert.equal(store.state.issue.key, 'MIUI-2');
  assert.equal(store.state.toast, null);
  assert.deepEqual(calls.filter(([m]) => m === 'jira.openInEditorTab').map(([, p]) => p.issueKey), ['MIUI-1', 'MIUI-1', 'MIUI-2']);
  store.dispose();
});

test('structured Editor open failures stay silent for rows and show worker error on manual open', async () => {
  const error = 'No default or active workspace';
  const { store } = setup({ handlers: {
    'jira.openInEditorTab': () => ({ ok: false, error }),
  } });
  await store.openIssue('MIUI-1');
  await new Promise(setImmediate);
  assert.equal(store.state.toast, null);
  assert.equal(store.state.detailError, '');
  assert.equal(store.state.issue.key, 'MIUI-1');
  assert.equal(await store.openInEditorTab(), null);
  assert.equal(store.state.toast.kind, 'error');
  assert.match(store.state.toast.message, /No default or active workspace/);
  store.dispose();
});

test('manual Editor open requires explicit ok true and returns confirmed success', async () => {
  for (const result of [undefined, null, {}, { ok: false }, { ok: 'true' }, { ok: true, workspacePath: '/data' }]) {
    const { store } = setup({ preferences: { clickIssueOpensEditor: false }, handlers: {
      'jira.openInEditorTab': () => result,
    } });
    await store.loadEditorPreferences();
    await store.openIssue('MIUI-1');
    const actual = await store.openInEditorTab();
    assert.equal(store.state.toast.kind, result?.ok === true ? 'success' : 'error');
    assert.equal(actual, result?.ok === true ? result : null);
    store.dispose();
  }
});

test('new row aborts previous open; out-of-order success is ignored even if transport ignores abort', async () => {
  const oldOpen = deferred();
  const newOpen = deferred();
  const { store, openSignals } = setup({ handlers: {
    'jira.openInEditorTab': ({ issueKey }) => issueKey === 'MIUI-1' ? oldOpen.promise : newOpen.promise,
  } });
  await store.openIssue('MIUI-1');
  assert.ok(openSignals[0] instanceof AbortSignal);
  assert.equal(openSignals[0].aborted, false);
  await store.openIssue('MIUI-2');
  assert.equal(openSignals[0].aborted, true);
  assert.equal(openSignals[1].aborted, false);
  newOpen.resolve({ ok: true });
  await new Promise(setImmediate);
  oldOpen.resolve({ ok: true });
  await new Promise(setImmediate);
  assert.equal(store.state.activeIssueKey, 'MIUI-2');
  assert.equal(store.state.issue.key, 'MIUI-2');
  assert.equal(store.state.toast, null);
  store.dispose();
});

test('repeated manual opens abort earlier request; only latest result may return or notify', async () => {
  for (const oldResult of [{ ok: true }, { ok: false, error: 'stale error' }]) {
    const first = deferred();
    const second = deferred();
    let count = 0;
    const { store, openSignals } = setup({ preferences: { clickIssueOpensEditor: false }, handlers: {
      'jira.openInEditorTab': () => ++count === 1 ? first.promise : second.promise,
    } });
    await store.loadEditorPreferences();
    await store.openIssue('MIUI-1');
    const older = store.openInEditorTab();
    const latest = store.openInEditorTab();
    assert.equal(openSignals[0].aborted, true);
    assert.equal(openSignals[1].aborted, false);
    second.resolve({ ok: false, error: 'latest error' });
    assert.equal(await latest, null);
    const latestToast = store.state.toast;
    assert.match(latestToast.message, /latest error/);
    first.resolve(oldResult);
    assert.equal(await older, null);
    assert.equal(store.state.toast, latestToast);
    store.dispose();
  }
});

test('switching issue cancels manual open even with auto-open disabled; returning to same key rejects old request', async () => {
  const pending = deferred();
  const { store, openSignals } = setup({ preferences: { clickIssueOpensEditor: false }, handlers: {
    'jira.openInEditorTab': () => pending.promise,
  } });
  await store.loadEditorPreferences();
  await store.openIssue('MIUI-1');
  const old = store.openInEditorTab();
  await store.openIssue('MIUI-2');
  assert.equal(openSignals[0].aborted, true);
  await store.openIssue('MIUI-1');
  pending.resolve({ ok: false, error: 'previous visit' });
  assert.equal(await old, null);
  assert.equal(store.state.toast, null);
  store.dispose();
});

test('leaving details or disposing aborts pending open without reporting cancellation', async () => {
  for (const action of ['backToList', 'dispose']) {
    const pending = deferred();
    const { store, openSignals } = setup({ preferences: { clickIssueOpensEditor: false }, handlers: {
      'jira.openInEditorTab': (_params, { signal }) => {
        signal.addEventListener('abort', () => pending.reject(new DOMException('Cancelled', 'AbortError')));
        return pending.promise;
      },
    } });
    await store.loadEditorPreferences();
    await store.openIssue('MIUI-1');
    const opened = store.openInEditorTab();
    store[action]();
    assert.equal(openSignals[0].aborted, true);
    assert.equal(await opened, null);
    assert.equal(store.state.toast, null);
    store.dispose();
  }
});
