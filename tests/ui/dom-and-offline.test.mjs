import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mountJiraApp } from '../../src/ui/app-view.js';
import { createOrcaBridge } from '../../src/ui/rpc.js';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function createFakeDom() {
  class ClassList {
    constructor(owner) {
      this.owner = owner;
    }
    _set() {
      return new Set((this.owner.className || '').split(/\s+/).filter(Boolean));
    }
    add(...tokens) {
      const s = this._set();
      for (const t of tokens) if (t) s.add(t);
      this.owner.className = [...s].join(' ');
    }
    remove(...tokens) {
      const s = this._set();
      for (const t of tokens) s.delete(t);
      this.owner.className = [...s].join(' ');
    }
    toggle(token, force) {
      const s = this._set();
      const shouldAdd = force === undefined ? !s.has(token) : Boolean(force);
      if (shouldAdd) s.add(token);
      else s.delete(token);
      this.owner.className = [...s].join(' ');
      return shouldAdd;
    }
    contains(token) {
      return this._set().has(token);
    }
  }

  class FakeElement {
    constructor(doc, tagName) {
      this.ownerDocument = doc;
      this.tagName = String(tagName).toUpperCase();
      this.className = '';
      this.classList = new ClassList(this);
      this.dataset = {};
      this.style = {};
      this.attributes = {};
      this.children = [];
      this.listeners = new Map();
      this._text = '';
      this.value = '';
      this.type = '';
      this.disabled = false;
      this.checked = false;
    }
    set textContent(v) {
      this._text = String(v ?? '');
      this.children = [];
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }
    getAttribute(k) {
      return this.attributes[k] ?? null;
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    replaceChildren(...nodes) {
      this.children = [...nodes];
    }
    addEventListener(type, handler) {
      const list = this.listeners.get(type) || [];
      list.push(handler);
      this.listeners.set(type, list);
    }
    removeEventListener(type, handler) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter((h) => h !== handler));
    }
    dispatch(type, event = {}) {
      const evt = { target: this, preventDefault() {}, ...event };
      for (const fn of this.listeners.get(type) || []) fn(evt);
    }
    focus() {
      this.ownerDocument.activeElement = this;
    }
    scrollIntoView() {}
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) {
        if (typeof c.findAll === 'function') c.findAll(pred, out);
      }
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
      if (selector === '[data-focus]') {
        return this.findAll((el) => Boolean(el.dataset && Object.keys(el.dataset).includes('focus')));
      }
      const focusMatch = selector.match(/^\[data-focus="([^"]+)"\]$/);
      if (focusMatch) {
        return this.findAll((el) => el.dataset?.focus === focusMatch[1]);
      }
      if (selector.startsWith('.')) {
        const cls = selector.slice(1);
        return this.findAll((el) => el.classList?.contains(cls));
      }
      return this.findAll((el) => el.tagName === selector.toUpperCase());
    }
  }

  const docListeners = new Map();
  const doc = {
    activeElement: null,
    body: null,
    createElement(tag) {
      return new FakeElement(doc, tag);
    },
    createElementNS(_ns, tag) {
      return new FakeElement(doc, tag);
    },
    createTextNode(text) {
      const node = new FakeElement(doc, '#TEXT');
      node._text = String(text ?? '');
      return node;
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      docListeners.set(type, list.filter((h) => h !== fn));
    },
  };
  doc.body = new FakeElement(doc, 'body');
  const root = new FakeElement(doc, 'div');
  doc.body.appendChild(root);
  return { doc, root };
}

test('DOM view mounting: Panel vs Custom Editor dual-column layout, masked auth inputs, and XSS neutralization', async () => {
  const issuePayload = {
    id: '1',
    key: 'MIUI-9001',
    fields: {
      summary: '音频外放无声 <img src=x onerror=alert(1)>',
      description: 'h1. 描述\n<script>evil()</script>\n* 日志见附件',
      status: { name: 'Open' },
      priority: { name: 'High' },
      issuetype: { name: 'Bug' },
      attachment: [
        { id: 'a1', filename: 'audio_flinger.log', size: 2048, mimeType: 'text/plain', content: 'https://jira.example.com/a1' },
      ],
      comment: {
        comments: [
          { id: 'c1', body: '评论 <svg onload=alert(1)>', author: { displayName: '王工' }, created: '2026-12-10T12:00:00Z' },
        ],
      },
    },
  };

  const makeBridge = () =>
    createOrcaBridge({
      plugin: {
        async request(method) {
          if (method === 'auth.getStatus') {
            return {
              configured: true,
              hasPatToken: true,
              hasCasPassword: true,
              hasCasAppKey: true,
              persistence: 'memory',
              authMode: 'cas_and_pat',
            };
          }
          if (method === 'auth.saveCredentials') {
            return {
              configured: true,
              hasPatToken: true,
              hasCasPassword: true,
              hasCasAppKey: true,
              persistence: 'memory',
              authMode: 'cas_and_pat',
            };
          }
          if (method === 'jira.searchIssues') {
            return { issues: [issuePayload], startAt: 0, maxResults: 20, total: 1 };
          }
          if (method === 'jira.getIssue') return issuePayload;
          if (method === 'jira.getEditorContext') {
            return { schema: 'xiaomi-jira/v1', issueKey: 'MIUI-9001', jiraUrl: 'https://jira.example.com' };
          }
          if (method === 'bots.list') return [{ name: 'audio-bot', specialty: 'Audio HAL' }];
          if (method === 'bots.listJobs') {
            return [
              {
                id: 'j1',
                issueKey: 'MIUI-9001',
                botName: 'audio-bot',
                state: 'completed',
                createdAt: '2026-12-10T12:05:00Z',
                updatedAt: '2026-12-10T12:06:00Z',
                chatId: 'chat-1',
                result: '排查结论 **DSP 超时** <script>boom()</script>',
              },
            ];
          }
          return { ok: true };
        },
        on() {
          return { dispose() {} };
        },
      },
      settings: { async get() { return { jiraUrl: 'https://jira.example.com' }; } },
      document: {
        async get() {
          return { version: 1, content: { kind: 'text', text: '{"schema":"xiaomi-jira/v1","issueKey":"MIUI-9001","jiraUrl":"https://jira.example.com"}' } };
        },
      },
    });

  // 1. Panel Mode
  const panelDom = createFakeDom();
  const panelApp = mountJiraApp({
    root: panelDom.root,
    mode: 'panel',
    bridge: makeBridge(),
    document: panelDom.doc,
  });
  await panelApp.ready;

  // Shows memory-only badge in topbar
  assert.match(panelDom.root.textContent, /仅内存模式/);

  // Open Auth Drawer: password fields must be masked (type="password") and NEVER echo stored values
  panelDom.root.querySelector('[data-focus="open-auth-drawer"]').dispatch('click');
  const patInput = panelDom.root.querySelector('[data-focus="cred-pat"]');
  assert.equal(patInput.type, 'password');
  assert.equal(patInput.value, '');

  patInput.value = 'new-secret-token';
  patInput.dispatch('input');
  panelDom.root.querySelector('[data-focus="btn-save-creds"]').dispatch('click');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(panelDom.root.querySelector('[data-focus="cred-pat"]').value, '');
  panelApp.store.setDrawerOpen(false);

  // Navigate to detail in Panel mode: must show "在 Editor 标签页大屏打开" button
  await panelApp.store.openIssue('MIUI-9001');
  assert.ok(panelDom.root.querySelector('[data-focus="btn-open-editor-tab"]'));
  assert.equal(panelDom.root.findAll((el) => el.tagName === 'SCRIPT').length, 0);
  panelApp.dispose();

  // 2. Custom Editor Mode
  const editorDom = createFakeDom();
  const editorApp = mountJiraApp({
    root: editorDom.root,
    mode: 'editor',
    bridge: makeBridge(),
    document: editorDom.doc,
  });
  await editorApp.ready;

  // Custom Editor renders dual-column containers and hides Panel-only "open in editor tab" button
  assert.ok(editorDom.root.querySelector('.detail-col-main'));
  assert.ok(editorDom.root.querySelector('.detail-col-side'));
  assert.equal(editorDom.root.querySelector('[data-focus="btn-open-editor-tab"]'), null);
  assert.match(editorDom.root.textContent, /交给 Orca Bot 分析/);
  assert.ok(editorDom.root.querySelector('[data-focus="btn-fill-comment-from-bot"]'));
  assert.ok(editorDom.root.querySelector('[data-focus="btn-open-bot-chat"]'));
  editorApp.dispose();
});

test('Editor preference drawer lists workspaces, toggles custom path and saves preferences without losing input on rerender', async () => {
  const { doc, root } = createFakeDom();
  const calls = [];
  let preferences = { defaultEditorWorkspace: 'local-1', clickIssueOpensEditor: true };
  const bridge = createOrcaBridge({
    settings: { get: async () => ({}) },
    plugin: {
      on: () => ({ dispose() {} }),
      async request(method, params) {
        calls.push([method, params]);
        if (method === 'auth.getStatus') return { configured: false };
        if (method === 'bots.list') return [];
        if (method === 'workspace.listWorkspaces') return { workspaces: [{ id: 'local-1', name: '工作区一', path: '/data/one', isActive: true }] };
        if (method === 'workspace.getEditorPreferences') return { ...preferences };
        if (method === 'workspace.setEditorPreferences') {
          preferences = { ...params };
          return preferences;
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    },
  });
  const app = mountJiraApp({ root, document: doc, bridge, mode: 'panel' });
  await app.ready;
  app.store.setDrawerOpen(true);
  await new Promise(setImmediate);
  const find = (key) => root.querySelector(`[data-focus="${key}"]`);
  assert.match(root.textContent, /大屏 Editor 偏好设置/);
  assert.match(find('editor-workspace').textContent, /跟随当前激活工作区（默认）.*工作区一.*自定义本地目录路径/);
  assert.equal(find('editor-workspace').value, 'local-1');
  assert.equal(find('editor-workspace-path'), null);
  const select = find('editor-workspace');
  select.value = '__custom__';
  select.dispatch('change');
  const input = find('editor-workspace-path');
  input.value = '/data/LinDoo/jira-views';
  input.dispatch('input');
  const checkbox = find('click-issue-opens-editor');
  checkbox.checked = false;
  checkbox.dispatch('change');
  assert.equal(find('editor-workspace-path').value, '/data/LinDoo/jira-views');
  find('save-editor-preferences').dispatch('click');
  await new Promise(setImmediate);
  assert.deepEqual(calls.find(([method]) => method === 'workspace.setEditorPreferences'), [
    'workspace.setEditorPreferences', { defaultEditorWorkspace: '/data/LinDoo/jira-views', clickIssueOpensEditor: false },
  ]);
  app.store.setDrawerOpen(false);
  app.store.setDrawerOpen(true);
  await new Promise(setImmediate);
  assert.equal(find('editor-workspace').value, '__custom__');
  assert.equal(find('editor-workspace-path').value, '/data/LinDoo/jira-views');
  assert.equal(find('click-issue-opens-editor').checked, false);
  app.dispose();
});

test('Offline self-containment: zero external CDN links, zero innerHTML, and all referenced assets exist locally', async () => {
  const uiFiles = [
    'panel/index.html',
    'panel/app.js',
    'editor/index.html',
    'editor/app.js',
    'src/ui/styles.css',
    'src/ui/sanitize.js',
    'src/ui/format.js',
    'src/ui/rpc.js',
    'src/ui/store.js',
    'src/ui/icons.js',
    'src/ui/app-view.js',
    'assets/icon.svg',
  ];

  for (const relPath of uiFiles) {
    const absPath = resolve(ROOT_DIR, relPath);
    await access(absPath, constants.R_OK);
    const content = await readFile(absPath, 'utf8');

    // No external CDN or remote asset URLs in HTML/CSS/JS
    assert.equal(
      /(?:https?:)?\/\/(?:cdn\.|unpkg\.com|jsdelivr\.net|cdnjs\.|fonts\.googleapis|fonts\.gstatic)/i.test(content),
      false,
      `External CDN URL forbidden in ${relPath}`,
    );

    if (relPath.endsWith('.html') || relPath.endsWith('.css')) {
      assert.equal(
        /https?:\/\//i.test(content),
        false,
        `Remote URL forbidden in static HTML/CSS ${relPath}`,
      );
    }

    if (relPath.endsWith('.js')) {
      // Forbid innerHTML / outerHTML / insertAdjacentHTML assignments/calls across all UI JS
      assert.equal(
        /\.\s*(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(content),
        false,
        `Unsafe HTML injection API forbidden in ${relPath}`,
      );
    }
  }

  // Verify binary PNG icon also exists and has valid PNG signature
  const pngBuf = await readFile(resolve(ROOT_DIR, 'assets/icon.png'));
  assert.deepEqual(
    [...pngBuf.subarray(0, 8)],
    [137, 80, 78, 71, 13, 10, 26, 10],
    'assets/icon.png must have a valid PNG header',
  );
});
