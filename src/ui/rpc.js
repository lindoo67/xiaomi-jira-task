/**
 * Frontend <-> Trusted Worker RPC & Orca Webview Host Bridge.
 * Strictly aligned with `src/shared/contracts.ts`.
 */

import { DEFAULT_SETTINGS } from './format.js';
import { sanitizeExternalUrl } from './sanitize.js';

export const RPC_METHODS = Object.freeze([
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

export const RPC_EVENTS = Object.freeze([
  'attachment:progress',
  'bot:jobUpdated',
]);

/**
 * Extracts raw `.xiaomi-jira` pointer content (string or EditorContext object)
 * from the snapshot returned by `orca.document.get()` or `orca.document.onDidChange`.
 */
export function extractDocumentContent(docSnapshot) {
  if (docSnapshot === null || docSnapshot === undefined) return null;
  if (typeof docSnapshot === 'string') return docSnapshot;
  if (typeof docSnapshot !== 'object') return null;

  if (docSnapshot.schema === 'xiaomi-jira/v1' && typeof docSnapshot.issueKey === 'string') {
    return docSnapshot;
  }
  if (typeof docSnapshot.content === 'string') {
    return docSnapshot.content;
  }
  if (docSnapshot.content && typeof docSnapshot.content === 'object') {
    if (typeof docSnapshot.content.text === 'string') {
      return docSnapshot.content.text;
    }
    if (docSnapshot.content.schema === 'xiaomi-jira/v1') {
      return docSnapshot.content;
    }
  }
  if (typeof docSnapshot.text === 'string') {
    return docSnapshot.text;
  }
  return null;
}

function cloneParams(params) {
  if (params === undefined) return undefined;
  return JSON.parse(JSON.stringify(params));
}

/**
 * Creates a strongly-typed RPC & host adapter around `globalThis.orca`.
 */
export function createOrcaBridge(orcaHost = globalThis.orca) {
  const getHost = () => orcaHost || globalThis.orca;

  async function request(method, params, options) {
    if (!RPC_METHODS.includes(method)) {
      throw new Error(`Unsupported RPC method: ${method}`);
    }
    const host = getHost();
    if (!host?.plugin || typeof host.plugin.request !== 'function') {
      throw new Error('未检测到 Orca 插件运行时桥接，请在 Orca IDE 中打开 XiaoMi Jira 视图。');
    }
    const payload = cloneParams(params);
    if (options !== undefined) {
      return host.plugin.request(method, payload, options);
    }
    return host.plugin.request(method, payload);
  }

  function on(event, handler) {
    if (!RPC_EVENTS.includes(event)) {
      throw new Error(`Unsupported RPC event: ${event}`);
    }
    const host = getHost();
    if (!host?.plugin || typeof host.plugin.on !== 'function') {
      return { dispose() {} };
    }
    const sub = host.plugin.on(event, handler);
    if (typeof sub === 'function') {
      return { dispose: sub };
    }
    if (sub && typeof sub.dispose === 'function') {
      return sub;
    }
    return { dispose() {} };
  }

  async function getSettings() {
    const host = getHost();
    try {
      if (host?.settings && typeof host.settings.get === 'function') {
        const raw = await host.settings.get();
        if (raw && typeof raw === 'object') {
          return { ...DEFAULT_SETTINGS, ...raw };
        }
      }
    } catch {
      // Fallback to defaults when settings capability is unavailable in standalone view
    }
    return { ...DEFAULT_SETTINGS };
  }

  function onSettingsChange(handler) {
    const host = getHost();
    try {
      if (host?.settings && typeof host.settings.onDidChange === 'function') {
        const sub = host.settings.onDidChange(handler);
        if (typeof sub === 'function') return { dispose: sub };
        if (sub && typeof sub.dispose === 'function') return sub;
      }
    } catch {
      // Ignore
    }
    return { dispose() {} };
  }

  async function getDocument() {
    const host = getHost();
    if (!host?.document || typeof host.document.get !== 'function') {
      throw new Error('当前页面未挂载 Custom Editor 文档上下文（orca.document.get 不可用）。');
    }
    return host.document.get();
  }

  function onDocumentChange(handler) {
    const host = getHost();
    try {
      if (host?.document && typeof host.document.onDidChange === 'function') {
        const sub = host.document.onDidChange(handler);
        if (typeof sub === 'function') return { dispose: sub };
        if (sub && typeof sub.dispose === 'function') return sub;
      }
    } catch {
      // Ignore
    }
    return { dispose() {} };
  }

  async function openExternal(rawUrl) {
    const safeUrl = sanitizeExternalUrl(rawUrl);
    if (!safeUrl) {
      throw new Error('链接地址无效或协议不安全（仅允许 http/https）。');
    }
    const host = getHost();
    if (host?.shell && typeof host.shell.openExternal === 'function') {
      return host.shell.openExternal(safeUrl);
    }
    if (typeof globalThis.open === 'function') {
      globalThis.open(safeUrl, '_blank', 'noopener,noreferrer');
      return { opened: true };
    }
    return { opened: false };
  }

  return {
    isAvailable: () => Boolean(getHost()?.plugin?.request),
    request,
    on,
    getSettings,
    onSettingsChange,
    getDocument,
    onDocumentChange,
    openExternal,

    // Explicit typed RPC helpers matching `src/shared/contracts.ts`
    getAuthStatus: () => request('auth.getStatus', undefined),
    saveCredentials: (credentials) => request('auth.saveCredentials', credentials),
    testConnection: () => request('auth.testConnection', undefined),
    clearCredentials: () => request('auth.clearCredentials', undefined),

    searchIssues: (params) => request('jira.searchIssues', params),
    getIssue: (issueKey) => request('jira.getIssue', { issueKey }),
    addComment: (issueKey, body) => request('jira.addComment', { issueKey, body }),
    listWorkspaces: () => request('workspace.listWorkspaces', undefined),
    getEditorPreferences: () => request('workspace.getEditorPreferences', undefined),
    setEditorPreferences: (preferences) => request('workspace.setEditorPreferences', preferences),
    openInEditorTab: (issueKeyOrParams, workspaceTarget) => {
      if (issueKeyOrParams && typeof issueKeyOrParams === 'object') {
        const { issueKey, workspaceTarget: target } = issueKeyOrParams;
        return request(
          'jira.openInEditorTab',
          target === undefined ? { issueKey } : { issueKey, workspaceTarget: target },
        );
      }
      return request(
        'jira.openInEditorTab',
        workspaceTarget === undefined
          ? { issueKey: issueKeyOrParams }
          : { issueKey: issueKeyOrParams, workspaceTarget },
      );
    },
    getEditorContext: (content) => request('jira.getEditorContext', { content }),

    downloadAttachment: (issueKey, attachmentId, confirmed) =>
      request('attachment.download', confirmed === undefined ? { issueKey, attachmentId } : { issueKey, attachmentId, confirmed }),
    saveAttachmentAs: (downloadId, destination) =>
      request('attachment.saveAs', { downloadId, destination }),

    listBots: () => request('bots.list', undefined),
    analyzeIssueWithBot: (params) => request('bots.analyzeIssue', params),
    getBotJob: (jobId) => request('bots.getJob', { jobId }),
    listBotJobs: (issueKey) => request('bots.listJobs', issueKey ? { issueKey } : undefined),
    openBotChat: (jobId) => request('bots.openChat', { jobId }),

    onAttachmentProgress: (handler) => on('attachment:progress', handler),
    onBotJobUpdated: (handler) => on('bot:jobUpdated', handler),
  };
}
