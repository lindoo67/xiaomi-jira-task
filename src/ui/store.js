/**
 * Reactive UI state store & workflow orchestrator for both Panel and Custom Editor.
 * Pure ES module with zero direct DOM dependencies so all state transitions can be
 * deterministically unit-tested in Node.js.
 */

import {
  DEFAULT_SETTINGS,
  DEFAULT_EDITOR_PREFERENCES,
  JQL_PRESETS,
  classifyAuthError,
  formatAuthModeLabel,
  formatBytes,
  isLargeAttachment,
  isLogLikeAttachment,
} from './format.js';
import { extractDocumentContent } from './rpc.js';
import { buildExternalIssueUrl } from './sanitize.js';

function matchPresetId(jql) {
  const normalized = String(jql || '').trim();
  const found = JQL_PRESETS.find((p) => p.jql === normalized);
  return found ? found.id : 'custom';
}

function isAbsoluteFilePath(filePath) {
  if (typeof filePath !== 'string') return false;
  const trimmed = filePath.trim();
  return trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed);
}

/**
 * Creates a new store instance for `mode` ('panel' | 'editor').
 */
export function createJiraStore({ bridge, mode = 'panel' }) {
  if (!bridge) {
    throw new Error('Bridge instance is required');
  }

  const listeners = new Set();
  const disposables = [];
  let authSeq = 0;
  let botsSeq = 0;
  let searchSeq = 0;
  let detailSeq = 0;
  let editorDocSeq = 0;
  let lastEditorRawContent = null;
  let focusCommentRequested = false;
  let preferencesSeq = 0;
  let preferenceDraftDirty = false;
  let editorOpenSeq = 0;
  let editorOpenController = null;

  // Per-issue isolated draft & in-flight state maps so switching issues during
  // pending RPCs never leaks drafts, loading locks, progress, or mutations across issues.
  const commentDraftsByIssue = new Map();
  const commentSubmittingByIssue = new Map();
  const botInstructionByIssue = new Map();
  const selectedAttachmentsByIssue = new Map();
  const botSubmittingByIssue = new Map();
  const botStatusHintByIssue = new Map();
  const attachmentProgressByIssue = new Map();
  const downloadingIdsByIssue = new Map();

  const state = {
    mode, // 'panel' | 'editor'
    initialized: false,

    // Settings & Auth Drawer
    drawerOpen: false,
    editorPreferences: { ...DEFAULT_EDITOR_PREFERENCES },
    editorPreferenceDraft: { workspaceSelection: '', customPath: '', clickIssueOpensEditor: true },
    workspaces: [],
    editorPreferencesLoading: false,
    editorPreferencesSaving: false,
    editorPreferencesError: '',
    workspacesError: '',
    settings: { ...DEFAULT_SETTINGS },
    authStatus: null,
    // 'loading' | 'unconfigured' | 'configured' | 'connected' | 'expired'
    connectionState: 'loading',
    connectedUser: null,
    authWorking: false,
    diagnostic: {
      kind: 'idle', // 'idle' | 'testing' | 'ok' | 'error'
      title: '',
      details: '',
    },

    // Panel Navigation & Issue List
    view: mode === 'editor' ? 'detail' : 'list', // 'list' | 'detail'
    activePreset: JQL_PRESETS[0].id,
    jql: DEFAULT_SETTINGS.defaultJql,
    startAt: 0,
    maxResults: 20,
    total: 0,
    issues: [],
    listLoading: false,
    listError: '',
    listScrollTop: 0,

    // Issue Detail & Custom Editor Context
    editorContext: null,
    activeIssueKey: '',
    issue: null,
    detailLoading: false,
    detailError: '',

    // Attachments & Progress (projected for `activeIssueKey`)
    attachmentProgress: {}, // { [attachmentId]: AttachmentProgress }
    downloadingIds: {}, // { [attachmentId]: boolean }
    downloadedByAttachment: {}, // { [`${issueKey}:${attachmentId}`]: DownloadedAttachment }
    confirmDialog: null, // { issueKey, attachment, afterConfirm: 'download' | 'saveAs' | 'botAnalyze', destination?: string }
    saveAsDialog: null, // { issueKey, attachment, destination, saving, error }

    // Orca Bot Analysis (projected for `activeIssueKey`)
    bots: [],
    botsLoading: false,
    botsError: '',
    selectedBotName: '',
    selectedAttachmentIds: [],
    attachmentSelectionIssueKey: '',
    botInstruction: '',
    botMode: 'question', // 'question' | 'handoff'
    botSubmitting: false,
    botStatusHint: '',
    botJobs: [],
    activeJobId: '',

    // Comments (projected for `activeIssueKey`)
    commentDraft: '',
    commentSubmitting: false,

    // Ephemeral notification banner
    toast: null, // { kind: 'info' | 'success' | 'error', message: string }
  };

  function emit() {
    for (const listener of listeners) {
      listener(state);
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function isActiveDetailIssue(issueKey) {
    return Boolean(issueKey) && state.activeIssueKey === issueKey;
  }

  function isViewingDetailIssue(issueKey) {
    return isActiveDetailIssue(issueKey) && (state.mode === 'editor' || state.view === 'detail');
  }

  function syncProjectedIssueState(issueKey) {
    if (!issueKey) {
      state.commentDraft = '';
      state.commentSubmitting = false;
      state.botInstruction = '';
      state.selectedAttachmentIds = [];
      state.attachmentSelectionIssueKey = '';
      state.botSubmitting = false;
      state.botStatusHint = '';
      state.attachmentProgress = {};
      state.downloadingIds = {};
      return;
    }
    state.commentDraft = commentDraftsByIssue.get(issueKey) ?? '';
    state.commentSubmitting = (commentSubmittingByIssue.get(issueKey) || 0) > 0;
    state.botInstruction = botInstructionByIssue.get(issueKey) ?? '';
    if (selectedAttachmentsByIssue.has(issueKey)) {
      state.selectedAttachmentIds = [...selectedAttachmentsByIssue.get(issueKey)];
      state.attachmentSelectionIssueKey = issueKey;
    } else {
      state.selectedAttachmentIds = [];
      state.attachmentSelectionIssueKey = '';
    }
    state.botSubmitting = (botSubmittingByIssue.get(issueKey) || 0) > 0;
    state.botStatusHint = botStatusHintByIssue.get(issueKey) ?? '';
    state.attachmentProgress = { ...(attachmentProgressByIssue.get(issueKey) || {}) };
    state.downloadingIds = { ...(downloadingIdsByIssue.get(issueKey) || {}) };
  }

  function consumeFocusCommentRequest() {
    const val = focusCommentRequested;
    focusCommentRequested = false;
    return val;
  }

  function setToast(kind, message) {
    state.toast = message ? { kind, message } : null;
    emit();
  }

  function dismissToast() {
    state.toast = null;
    emit();
  }

  function syncConnectionStateFromStatus(status) {
    state.authStatus = status;
    if (!status || !status.configured) {
      state.connectionState = 'unconfigured';
      state.connectedUser = null;
    } else if (state.connectionState === 'loading' || state.connectionState === 'unconfigured') {
      state.connectionState = state.connectedUser ? 'connected' : 'configured';
    }
  }

  function handleRpcError(error, contextLabel = '') {
    const info = classifyAuthError(error, state.authStatus?.authMode || state.settings.authMode);
    if (info.isSessionExpired) {
      state.connectionState = 'expired';
    }
    const prefix = contextLabel ? `${contextLabel}：` : '';
    return info.diagnosticHint ? `${prefix}${info.message}（${info.diagnosticHint}）` : `${prefix}${info.message}`;
  }

  async function refreshSettingsAndAuth() {
    const seq = ++authSeq;
    const [settings, status] = await Promise.all([
      bridge.getSettings(),
      bridge.getAuthStatus(),
    ]);
    if (seq === authSeq) {
      state.settings = settings;
      syncConnectionStateFromStatus(status);
    }
    return { settings: state.settings, status: state.authStatus ?? status };
  }

  async function loadBots() {
    const seq = ++botsSeq;
    state.botsLoading = true;
    state.botsError = '';
    emit();
    try {
      const list = await bridge.listBots();
      if (seq !== botsSeq) return;
      state.bots = Array.isArray(list) ? list.filter((b) => b && typeof b.name === 'string') : [];
      if (!state.selectedBotName && state.bots.length > 0) {
        state.selectedBotName = state.bots[0].name;
      } else if (state.selectedBotName && !state.bots.some((b) => b.name === state.selectedBotName)) {
        state.selectedBotName = state.bots[0]?.name || '';
      }
    } catch (error) {
      if (seq !== botsSeq) return;
      state.botsError = error instanceof Error ? error.message : String(error);
    } finally {
      if (seq === botsSeq) {
        state.botsLoading = false;
        emit();
      }
    }
  }

  function resetEditorPreferenceDraft() {
    const target = state.editorPreferences.defaultEditorWorkspace;
    state.editorPreferenceDraft = {
      workspaceSelection: isAbsoluteFilePath(target) ? '__custom__' : target,
      customPath: isAbsoluteFilePath(target) ? target : '',
      clickIssueOpensEditor: state.editorPreferences.clickIssueOpensEditor,
    };
    preferenceDraftDirty = false;
  }

  async function loadEditorPreferences() {
    const seq = ++preferencesSeq;
    state.editorPreferencesLoading = true;
    state.editorPreferencesError = '';
    state.workspacesError = '';
    emit();
    const [preferences, workspaces] = await Promise.allSettled([
      Promise.resolve().then(() => bridge.getEditorPreferences()),
      Promise.resolve().then(() => bridge.listWorkspaces()),
    ]);
    if (seq !== preferencesSeq) return;
    if (preferences.status === 'fulfilled') {
      state.editorPreferences = { ...DEFAULT_EDITOR_PREFERENCES, ...preferences.value };
      if (!preferenceDraftDirty) resetEditorPreferenceDraft();
    } else {
      state.editorPreferencesError = '读取大屏偏好失败，请重新打开设置重试。';
    }
    if (workspaces.status === 'fulfilled') {
      state.workspaces = Array.isArray(workspaces.value?.workspaces) ? workspaces.value.workspaces : [];
    } else {
      state.workspacesError = '工作区列表读取失败，仍可填写自定义本地目录。';
    }
    state.editorPreferencesLoading = false;
    emit();
  }

  function updateEditorPreferenceDraft(patch, options = {}) {
    if (state.editorPreferencesSaving) return;
    Object.assign(state.editorPreferenceDraft, patch);
    preferenceDraftDirty = true;
    state.editorPreferencesError = '';
    if (!options.silent) emit();
  }

  async function saveEditorPreferences() {
    if (state.editorPreferencesSaving || state.editorPreferencesLoading) return null;
    const draft = state.editorPreferenceDraft;
    const target = draft.workspaceSelection === '__custom__' ? draft.customPath.trim() : draft.workspaceSelection;
    if (draft.workspaceSelection === '__custom__' && !isAbsoluteFilePath(target)) {
      state.editorPreferencesError = '请输入本地目录的绝对路径，例如 /data/LinDoo/jira-views。';
      emit();
      return null;
    }
    ++preferencesSeq;
    state.editorPreferencesSaving = true;
    state.editorPreferencesError = '';
    emit();
    try {
      const saved = await bridge.setEditorPreferences({
        defaultEditorWorkspace: target,
        clickIssueOpensEditor: draft.clickIssueOpensEditor,
      });
      state.editorPreferences = { ...DEFAULT_EDITOR_PREFERENCES, ...saved };
      resetEditorPreferenceDraft();
      setToast('success', '大屏 Editor 偏好已保存');
      return saved;
    } catch (error) {
      state.editorPreferencesError = error instanceof Error ? error.message : String(error);
      return null;
    } finally {
      state.editorPreferencesSaving = false;
      emit();
    }
  }

  async function searchIssues(overrides = {}) {
    if (typeof overrides.startAt === 'number') {
      state.startAt = Math.max(0, overrides.startAt);
    }
    if (typeof overrides.jql === 'string') {
      state.jql = overrides.jql;
      state.activePreset = matchPresetId(state.jql);
    }
    const seq = ++searchSeq;
    const requestedStartAt = state.startAt;
    const requestedMaxResults = state.maxResults;
    const query = state.jql.trim() || state.settings.defaultJql || DEFAULT_SETTINGS.defaultJql;

    state.listLoading = true;
    state.listError = '';
    emit();

    try {
      const result = await bridge.searchIssues({
        jql: query,
        startAt: requestedStartAt,
        maxResults: requestedMaxResults,
      });
      if (seq !== searchSeq) return null;
      state.issues = Array.isArray(result?.issues) ? result.issues : [];
      state.startAt = Number.isInteger(result?.startAt) ? result.startAt : requestedStartAt;
      state.maxResults = Number.isInteger(result?.maxResults) ? result.maxResults : requestedMaxResults;
      state.total = Number.isInteger(result?.total) ? result.total : state.issues.length;
      if (state.connectionState === 'expired' || state.connectionState === 'configured') {
        state.connectionState = state.connectedUser ? 'connected' : 'configured';
      }
      return result;
    } catch (error) {
      if (seq !== searchSeq) return null;
      state.listError = handleRpcError(error, '加载 Issue 列表失败');
      return null;
    } finally {
      if (seq === searchSeq) {
        state.listLoading = false;
        emit();
      }
    }
  }

  function applyDefaultAttachmentSelection(issue) {
    if (!issue || !issue.key) return;
    const attachments = Array.isArray(issue.fields?.attachment) ? issue.fields.attachment : [];
    let selectedIds;
    if (!selectedAttachmentsByIssue.has(issue.key)) {
      selectedIds = attachments
        .filter((att) => isLogLikeAttachment(att))
        .map((att) => att.id);
    } else {
      const validIds = new Set(attachments.map((att) => att.id));
      selectedIds = selectedAttachmentsByIssue
        .get(issue.key)
        .filter((id) => validIds.has(id));
    }
    selectedAttachmentsByIssue.set(issue.key, selectedIds);
    if (isActiveDetailIssue(issue.key)) {
      state.attachmentSelectionIssueKey = issue.key;
      state.selectedAttachmentIds = [...selectedIds];
    }
  }

  function upsertBotJob(job) {
    if (!job || !job.id || !job.issueKey) return false;
    if (!isActiveDetailIssue(job.issueKey)) return false;
    const idx = state.botJobs.findIndex((j) => j.id === job.id);
    if (idx >= 0) {
      state.botJobs[idx] = { ...state.botJobs[idx], ...job };
    } else {
      state.botJobs.unshift({ ...job });
    }
    state.botJobs.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    if (!state.activeJobId) {
      state.activeJobId = job.id;
    }
    return true;
  }

  async function openIssue(issueKey, options = {}) {
    if (!issueKey) return null;
    if (state.mode === 'panel' && state.view === 'list' && typeof options.scrollTop === 'number') {
      state.listScrollTop = options.scrollTop;
    }
    const targetIssueKey = String(issueKey);
    const isNewIssue = state.activeIssueKey !== targetIssueKey;
    if (isNewIssue) cancelEditorOpen();
    const autoOpenEditor = state.mode === 'panel' && state.editorPreferences.clickIssueOpensEditor
      && (state.view === 'list' || isNewIssue);
    state.view = 'detail';
    state.activeIssueKey = targetIssueKey;
    state.detailLoading = true;
    state.detailError = '';

    if (state.confirmDialog && state.confirmDialog.issueKey !== targetIssueKey) {
      state.confirmDialog = null;
    }
    if (state.saveAsDialog && state.saveAsDialog.issueKey !== targetIssueKey) {
      state.saveAsDialog = null;
    }

    if (isNewIssue) {
      state.issue = null;
      state.botJobs = [];
      state.activeJobId = '';
      focusCommentRequested = false;
      syncProjectedIssueState(targetIssueKey);
    }

    const seq = ++detailSeq;
    emit();

    if (autoOpenEditor) {
      // Capture the row's key; background failures must never interrupt sidebar reading.
      void requestEditorOpen(targetIssueKey, { silent: true });
    }

    try {
      const [issue, jobs] = await Promise.all([
        bridge.getIssue(targetIssueKey),
        bridge.listBotJobs(targetIssueKey).catch(() => []),
      ]);
      if (seq !== detailSeq || !isActiveDetailIssue(targetIssueKey)) return null;
      if (issue?.key && issue.key !== targetIssueKey) return null;

      const normalizedIssue = issue && !issue.key ? { ...issue, key: targetIssueKey } : issue;
      state.issue = normalizedIssue;
      applyDefaultAttachmentSelection(normalizedIssue);

      // Update corresponding row in cached list if present
      if (normalizedIssue?.key) {
        const listIdx = state.issues.findIndex((item) => item.key === normalizedIssue.key);
        if (listIdx >= 0) {
          state.issues[listIdx] = normalizedIssue;
        }
      }

      const sortedJobs = Array.isArray(jobs)
        ? jobs
          .filter((j) => !j?.issueKey || j.issueKey === targetIssueKey)
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        : [];
      state.botJobs = sortedJobs;
      if (!state.activeJobId || !sortedJobs.some((j) => j.id === state.activeJobId)) {
        state.activeJobId = sortedJobs[0]?.id || '';
      }
      if (state.connectionState === 'expired') {
        state.connectionState = state.connectedUser ? 'connected' : 'configured';
      }
      return normalizedIssue;
    } catch (error) {
      if (seq !== detailSeq || !isActiveDetailIssue(targetIssueKey)) return null;
      state.detailError = handleRpcError(error, `加载 ${targetIssueKey} 详情失败`);
      return null;
    } finally {
      if (seq === detailSeq && isActiveDetailIssue(targetIssueKey)) {
        state.detailLoading = false;
        emit();
      }
    }
  }

  async function loadEditorDocument(docSnapshot) {
    cancelEditorOpen();
    const docSeq = ++editorDocSeq;
    // Invalidate any in-flight `openIssue` started by a previous document snapshot
    detailSeq += 1;
    state.detailLoading = true;
    state.detailError = '';
    emit();

    try {
      const snapshot = docSnapshot !== undefined ? docSnapshot : await bridge.getDocument();
      if (docSeq !== editorDocSeq) return null;

      const content = extractDocumentContent(snapshot);
      if (!content) {
        throw new Error('未能读取 .xiaomi-jira 指针文件内容，请检查文件格式。');
      }
      const serialized = typeof content === 'string' ? content.trim() : JSON.stringify(content);
      if (
        serialized === lastEditorRawContent &&
        state.issue &&
        state.editorContext?.issueKey &&
        state.issue.key === state.editorContext.issueKey &&
        !state.detailError
      ) {
        state.detailLoading = false;
        emit();
        return state.issue;
      }

      const ctx = await bridge.getEditorContext(content);
      if (docSeq !== editorDocSeq) return null;

      lastEditorRawContent = serialized;
      state.editorContext = ctx;
      return await openIssue(ctx.issueKey);
    } catch (error) {
      if (docSeq !== editorDocSeq) return null;
      detailSeq += 1;
      lastEditorRawContent = null;
      state.editorContext = null;
      state.activeIssueKey = '';
      state.issue = null;
      state.botJobs = [];
      state.activeJobId = '';
      state.confirmDialog = null;
      state.saveAsDialog = null;
      syncProjectedIssueState('');
      state.detailLoading = false;
      state.detailError = handleRpcError(error, '解析 Custom Editor 视图失败');
      emit();
      return null;
    }
  }

  async function bootstrap() {
    disposables.push(
      bridge.onAttachmentProgress((progress) => {
        if (!progress || !progress.attachmentId || !progress.issueKey) return;
        const issueMap = attachmentProgressByIssue.get(progress.issueKey) || {};
        issueMap[progress.attachmentId] = progress;
        attachmentProgressByIssue.set(progress.issueKey, issueMap);
        if (!isActiveDetailIssue(progress.issueKey)) return;
        state.attachmentProgress[progress.attachmentId] = progress;
        emit();
      }),
      bridge.onBotJobUpdated((job) => {
        if (!job || !job.id || !job.issueKey) return;
        if (!upsertBotJob(job)) return;
        state.activeJobId = job.id;
        emit();
      }),
      bridge.onSettingsChange(() => {
        void refreshSettingsAndAuth().then(() => emit()).catch(() => {});
      }),
    );

    if (mode === 'editor') {
      disposables.push(
        bridge.onDocumentChange((doc) => {
          void loadEditorDocument(doc);
        }),
      );
    }

    try {
      const [{ settings, status }] = await Promise.all([
        refreshSettingsAndAuth(),
        loadEditorPreferences(),
      ]);
      state.jql = settings.defaultJql || DEFAULT_SETTINGS.defaultJql;
      state.activePreset = matchPresetId(state.jql);
      state.initialized = true;
      emit();

      // Load available Orca Bots in background
      void loadBots();

      if (mode === 'editor') {
        await loadEditorDocument();
      } else if (status?.configured) {
        await searchIssues({ startAt: 0 });
      }
    } catch (error) {
      state.initialized = true;
      state.connectionState = 'unconfigured';
      const msg = error instanceof Error ? error.message : String(error);
      if (mode === 'editor') {
        state.detailError = msg;
      } else {
        state.listError = msg;
      }
      emit();
    }
  }

  // --- Auth Drawer Actions ---

  function setDrawerOpen(open) {
    state.drawerOpen = Boolean(open);
    if (open && !state.editorPreferencesSaving) {
      resetEditorPreferenceDraft();
      void loadEditorPreferences();
    }
    emit();
  }

  async function saveCredentials(draft = {}) {
    const payload = {};
    if (typeof draft.patToken === 'string' && draft.patToken.trim().length > 0) {
      payload.patToken = draft.patToken.trim();
    }
    if (typeof draft.casPassword === 'string' && draft.casPassword.length > 0) {
      payload.casPassword = draft.casPassword;
    }
    if (typeof draft.casAppKey === 'string' && draft.casAppKey.trim().length > 0) {
      payload.casAppKey = draft.casAppKey.trim();
    }

    if (Object.keys(payload).length === 0) {
      state.diagnostic = {
        kind: 'error',
        title: '未输入需要保存的凭证',
        details: '请在上方掩码输入框中填写至少一项（PAT Token、CAS 密码或 CAS App Key）后再点击保存。',
      };
      emit();
      return null;
    }

    const seq = ++authSeq;
    state.authWorking = true;
    emit();
    try {
      const status = await bridge.saveCredentials(payload);
      if (seq === authSeq) {
        syncConnectionStateFromStatus(status);
        if (status.configured) {
          state.connectionState = state.connectedUser ? 'connected' : 'configured';
        }
      }
      const modeDesc = status.persistence === 'memory'
        ? '当前运行环境无系统密钥环，凭证已存入内存会话（重启后需重填）。'
        : '凭证已通过系统加密密钥环安全持久化。';
      state.diagnostic = {
        kind: 'ok',
        title: '凭证已安全保存',
        details: `${modeDesc} 可点击“测试连接”验证 CAS 网关与 PAT 权限。`,
      };
      setToast('success', '凭证已保存');

      if (status.configured) {
        if (state.mode === 'panel' && state.issues.length === 0) {
          void searchIssues({ startAt: 0 });
        } else if (state.mode === 'editor' && !state.issue) {
          void loadEditorDocument();
        }
      }
      return status;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      state.diagnostic = {
        kind: 'error',
        title: '保存凭证失败',
        details: msg,
      };
      return null;
    } finally {
      state.authWorking = false;
      emit();
    }
  }

  async function testConnection() {
    state.authWorking = true;
    state.diagnostic = {
      kind: 'testing',
      title: '正在测试 Jira 连接…',
      details: '正在校验 CAS 网关票据与 Jira REST API (/rest/api/2/myself) 响应…',
    };
    emit();

    try {
      const [, result] = await Promise.all([
        refreshSettingsAndAuth(),
        bridge.testConnection(),
      ]);
      const user = result?.user || {};
      const userName = user.displayName || user.name || '已认证用户';
      state.connectedUser = user;
      state.connectionState = 'connected';

      const status = state.authStatus;
      const modeText = formatAuthModeLabel(status?.authMode || state.settings.authMode);
      const checks = [
        `认证模式：${modeText}`,
        `PAT 凭证：${status?.hasPatToken ? '已就绪' : '未配置'}`,
        `CAS 凭证：${status?.hasCasPassword && status?.hasCasAppKey ? '密码与 AppKey 已就绪' : '部分未配置'}`,
        `存储模式：${status?.persistence === 'memory' ? '仅内存模式' : '系统加密存储'}`,
      ];
      state.diagnostic = {
        kind: 'ok',
        title: `连接正常 · 当前用户：${userName}`,
        details: checks.join(' ｜ '),
      };
      setToast('success', `已连接 Jira（${userName}）`);

      if (state.mode === 'panel' && (state.issues.length === 0 || state.listError)) {
        void searchIssues({ startAt: state.startAt });
      } else if (state.mode === 'editor' && (!state.issue || state.detailError)) {
        void loadEditorDocument();
      }
      return result;
    } catch (error) {
      const info = classifyAuthError(error, state.authStatus?.authMode || state.settings.authMode);
      if (info.isSessionExpired) {
        state.connectionState = 'expired';
      }
      state.diagnostic = {
        kind: 'error',
        title: '连接测试未通过',
        details: info.diagnosticHint ? `${info.message}\n诊断建议：${info.diagnosticHint}` : info.message,
      };
      return null;
    } finally {
      state.authWorking = false;
      emit();
    }
  }

  async function clearCredentials() {
    const seq = ++authSeq;
    state.authWorking = true;
    emit();
    try {
      const status = await bridge.clearCredentials();
      if (seq === authSeq) {
        state.connectedUser = null;
        syncConnectionStateFromStatus(status);
        state.connectionState = 'unconfigured';
      }
      state.diagnostic = {
        kind: 'idle',
        title: '已清除所有本地凭证',
        details: '内存会话与系统密钥环中的 PAT Token、CAS 密码及 CAS App Key 均已移除。',
      };
      setToast('info', '本地凭证已清除');
      return status;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      state.diagnostic = {
        kind: 'error',
        title: '清除凭证失败',
        details: msg,
      };
      return null;
    } finally {
      state.authWorking = false;
      emit();
    }
  }

  // --- List & Pagination Actions ---

  function selectPreset(presetId) {
    const preset = JQL_PRESETS.find((p) => p.id === presetId);
    if (!preset) return Promise.resolve(null);
    state.activePreset = preset.id;
    state.jql = preset.jql;
    state.startAt = 0;
    return searchIssues({ startAt: 0 });
  }

  function setJql(jql, options = {}) {
    state.jql = String(jql ?? '');
    state.activePreset = matchPresetId(state.jql);
    if (!options.silent) emit();
  }

  function setMaxResults(limit) {
    const parsed = Number(limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
      return Promise.resolve(null);
    }
    state.maxResults = parsed;
    state.startAt = 0;
    return searchIssues({ startAt: 0 });
  }

  function nextPage() {
    if (state.listLoading || state.startAt + state.maxResults >= state.total) {
      return Promise.resolve(null);
    }
    return searchIssues({ startAt: state.startAt + state.maxResults });
  }

  function prevPage() {
    if (state.listLoading || state.startAt <= 0) {
      return Promise.resolve(null);
    }
    return searchIssues({ startAt: Math.max(0, state.startAt - state.maxResults) });
  }

  function backToList() {
    if (state.mode !== 'panel') return;
    cancelEditorOpen();
    state.view = 'list';
    state.detailError = '';
    state.confirmDialog = null;
    state.saveAsDialog = null;
    emit();
  }

  // --- Detail & Attachment Actions ---

  function cancelEditorOpen() {
    ++editorOpenSeq;
    editorOpenController?.abort();
    editorOpenController = null;
  }

  async function requestEditorOpen(targetIssueKey, { silent = false } = {}) {
    if (!targetIssueKey) return null;
    cancelEditorOpen();
    const seq = editorOpenSeq;
    const detailRequestSeq = detailSeq;
    const controller = new AbortController();
    editorOpenController = controller;
    const isCurrent = () => seq === editorOpenSeq && !controller.signal.aborted
      && detailRequestSeq === detailSeq && isViewingDetailIssue(targetIssueKey);
    try {
      // The generic bridge request forwards the AbortSignal without cloning it into RPC data.
      const res = await bridge.request('jira.openInEditorTab', { issueKey: targetIssueKey }, { signal: controller.signal });
      if (!isCurrent()) return null;
      if (res?.ok !== true) {
        throw new Error(res?.error || '打开大屏标签页失败，未收到成功确认。');
      }
      if (!silent) {
        setToast('success', `已在 Editor 标签页打开 ${targetIssueKey}`);
      }
      return res;
    } catch (error) {
      if (!silent && isCurrent()) {
        setToast('error', handleRpcError(error, '打开大屏标签页失败'));
      }
      return null;
    } finally {
      if (editorOpenController === controller) editorOpenController = null;
    }
  }

  async function openInEditorTab() {
    return requestEditorOpen(state.activeIssueKey);
  }

  async function openIssueInBrowser() {
    const targetIssueKey = state.activeIssueKey;
    const url = buildExternalIssueUrl(
      state.editorContext?.jiraUrl || state.settings.jiraUrl,
      targetIssueKey,
    );
    if (!url) {
      setToast('error', '未配置有效的 jiraUrl，无法在外部浏览器打开链接。');
      return null;
    }
    try {
      return await bridge.openExternal(url);
    } catch (error) {
      setToast('error', error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  function findAttachment(attachmentId, issueObj = state.issue) {
    const list = issueObj?.fields?.attachment;
    if (!Array.isArray(list)) return null;
    return list.find((a) => a.id === attachmentId) || null;
  }

  function setIssueDownloadingFlag(issueKey, attachmentId, active) {
    const map = downloadingIdsByIssue.get(issueKey) || {};
    if (active) {
      map[attachmentId] = true;
    } else {
      delete map[attachmentId];
    }
    downloadingIdsByIssue.set(issueKey, map);
    if (isActiveDetailIssue(issueKey)) {
      if (active) {
        state.downloadingIds[attachmentId] = true;
      } else {
        delete state.downloadingIds[attachmentId];
      }
    }
  }

  function setIssueAttachmentProgress(issueKey, attachmentId, progress) {
    const map = attachmentProgressByIssue.get(issueKey) || {};
    map[attachmentId] = progress;
    attachmentProgressByIssue.set(issueKey, map);
    if (isActiveDetailIssue(issueKey)) {
      state.attachmentProgress[attachmentId] = progress;
    }
  }

  async function downloadAttachment(attachmentId, options = {}) {
    const targetIssueKey = options.issueKey || state.activeIssueKey;
    const attachment =
      options.attachment ||
      (state.issue?.key === targetIssueKey ? findAttachment(attachmentId, state.issue) : null);
    if (!targetIssueKey || !attachment) return null;

    const confirmed = options.confirmed === true;
    setIssueDownloadingFlag(targetIssueKey, attachmentId, true);
    emit();

    try {
      const downloaded = await bridge.downloadAttachment(
        targetIssueKey,
        attachmentId,
        confirmed ? true : undefined,
      );
      state.downloadedByAttachment[`${targetIssueKey}:${attachmentId}`] = downloaded;
      setIssueAttachmentProgress(targetIssueKey, attachmentId, {
        downloadId: downloaded.id,
        issueKey: targetIssueKey,
        attachmentId,
        bytes: downloaded.bytes,
        total: attachment.size,
        state: 'complete',
      });
      if (!options.silent) {
        setToast('success', `附件已下载：${downloaded.filename} (${formatBytes(downloaded.bytes)})`);
      }
      return downloaded;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (/ATTACHMENT_CONFIRM_REQUIRED/.test(msg)) {
        if (isViewingDetailIssue(targetIssueKey)) {
          state.confirmDialog = {
            issueKey: targetIssueKey,
            attachment,
            afterConfirm: options.afterConfirm || 'download',
            destination: options.destination || '',
            botSnapshot: options.botSnapshot || null,
          };
        }
        return null;
      }
      if (!options.silent) {
        setToast('error', handleRpcError(error, `下载 ${attachment.filename} 失败`));
      }
      throw error;
    } finally {
      setIssueDownloadingFlag(targetIssueKey, attachmentId, false);
      emit();
    }
  }

  async function confirmLargeAttachmentDownload() {
    const pending = state.confirmDialog;
    if (!pending) return null;
    state.confirmDialog = null;
    emit();

    if (!isViewingDetailIssue(pending.issueKey)) {
      return null;
    }

    if (pending.afterConfirm === 'botAnalyze') {
      return submitBotAnalysis({
        confirmedLarge: true,
        snapshot: pending.botSnapshot || undefined,
      });
    }
    try {
      const downloaded = await downloadAttachment(pending.attachment.id, {
        issueKey: pending.issueKey,
        attachment: pending.attachment,
        confirmed: true,
        afterConfirm: pending.afterConfirm,
      });
      if (downloaded && pending.afterConfirm === 'saveAs') {
        if (pending.destination && isAbsoluteFilePath(pending.destination)) {
          const saved = await bridge.saveAttachmentAs(downloaded.id, pending.destination);
          setToast('success', `已另存为：${saved.path}`);
          return saved;
        }
        if (isViewingDetailIssue(pending.issueKey)) {
          openSaveAsDialog(pending.attachment.id);
        }
      }
      return downloaded;
    } catch {
      return null;
    }
  }

  function cancelConfirmDialog() {
    state.confirmDialog = null;
    emit();
  }

  function openSaveAsDialog(attachmentId) {
    const targetIssueKey = state.activeIssueKey;
    const attachment = state.issue?.key === targetIssueKey
      ? findAttachment(attachmentId, state.issue)
      : null;
    if (!targetIssueKey || !attachment) return;
    const safeDefaultName = String(attachment.filename || 'attachment.bin').replace(/[\\/]/g, '_');
    state.saveAsDialog = {
      issueKey: targetIssueKey,
      attachment,
      destination: `/tmp/${safeDefaultName}`,
      saving: false,
      error: '',
    };
    emit();
  }

  function updateSaveAsDestination(destination, options = {}) {
    if (!state.saveAsDialog) return;
    state.saveAsDialog.destination = String(destination ?? '');
    state.saveAsDialog.error = '';
    if (!options.silent) emit();
  }

  function closeSaveAsDialog() {
    state.saveAsDialog = null;
    emit();
  }

  async function confirmSaveAs(customDestination) {
    const dlg = state.saveAsDialog;
    if (!dlg || dlg.saving) return null;
    const destination = String(customDestination ?? dlg.destination ?? '').trim();
    if (!isAbsoluteFilePath(destination)) {
      dlg.error = '请输入绝对目标路径（例如 /tmp/logcat.txt）。';
      emit();
      return null;
    }

    const targetIssueKey = dlg.issueKey;
    const targetAttachment = dlg.attachment;
    dlg.destination = destination;
    dlg.saving = true;
    dlg.error = '';
    emit();

    try {
      const cacheKey = `${targetIssueKey}:${targetAttachment.id}`;
      let downloaded = state.downloadedByAttachment[cacheKey];
      if (!downloaded) {
        downloaded = await downloadAttachment(targetAttachment.id, {
          issueKey: targetIssueKey,
          attachment: targetAttachment,
          afterConfirm: 'saveAs',
          destination,
          silent: true,
        });
        if (!downloaded) {
          if (state.saveAsDialog === dlg) {
            state.saveAsDialog = null;
          }
          emit();
          return null;
        }
      }
      const saved = await bridge.saveAttachmentAs(downloaded.id, destination);
      if (state.saveAsDialog === dlg) {
        state.saveAsDialog = null;
      }
      setToast('success', `已另存为：${saved.path}`);
      return saved;
    } catch (error) {
      if (state.saveAsDialog === dlg) {
        dlg.saving = false;
        dlg.error = error instanceof Error ? error.message : String(error);
      }
      emit();
      return null;
    }
  }

  // --- Orca Bot Analysis Actions ---

  function setSelectedBot(botName) {
    state.selectedBotName = String(botName ?? '');
    emit();
  }

  function setBotInstruction(text, options = {}) {
    const normalized = String(text ?? '');
    state.botInstruction = normalized;
    if (state.activeIssueKey) {
      botInstructionByIssue.set(state.activeIssueKey, normalized);
    }
    if (!options.silent) emit();
  }

  function setBotMode(botMode) {
    if (botMode === 'question' || botMode === 'handoff') {
      state.botMode = botMode;
      emit();
    }
  }

  function toggleBotAttachment(attachmentId) {
    const idx = state.selectedAttachmentIds.indexOf(attachmentId);
    if (idx >= 0) {
      state.selectedAttachmentIds.splice(idx, 1);
    } else {
      state.selectedAttachmentIds.push(attachmentId);
    }
    if (state.activeIssueKey) {
      selectedAttachmentsByIssue.set(state.activeIssueKey, [...state.selectedAttachmentIds]);
    }
    emit();
  }

  function selectAllBotAttachments() {
    const attachments = Array.isArray(state.issue?.fields?.attachment)
      ? state.issue.fields.attachment
      : [];
    state.selectedAttachmentIds = attachments.map((a) => a.id);
    if (state.activeIssueKey) {
      selectedAttachmentsByIssue.set(state.activeIssueKey, [...state.selectedAttachmentIds]);
    }
    emit();
  }

  function clearAllBotAttachments() {
    state.selectedAttachmentIds = [];
    if (state.activeIssueKey) {
      selectedAttachmentsByIssue.set(state.activeIssueKey, []);
    }
    emit();
  }

  function selectActiveJob(jobId) {
    state.activeJobId = String(jobId ?? '');
    emit();
  }

  function setIssueBotStatus(issueKey, submittingDelta, hint) {
    const nextCount = Math.max(0, (botSubmittingByIssue.get(issueKey) || 0) + submittingDelta);
    if (nextCount > 0) {
      botSubmittingByIssue.set(issueKey, nextCount);
    } else {
      botSubmittingByIssue.delete(issueKey);
    }
    if (hint !== undefined) {
      if (hint) {
        botStatusHintByIssue.set(issueKey, hint);
      } else {
        botStatusHintByIssue.delete(issueKey);
      }
    }
    if (isActiveDetailIssue(issueKey)) {
      state.botSubmitting = nextCount > 0;
      state.botStatusHint = botStatusHintByIssue.get(issueKey) ?? '';
    }
  }

  async function submitBotAnalysis(options = {}) {
    const snapshot = options.snapshot || {
      issueKey: state.activeIssueKey,
      botName: state.selectedBotName,
      botMode: state.botMode,
      question: state.botInstruction.trim(),
      attachmentIds: [...state.selectedAttachmentIds],
      attachmentsById: new Map(
        (state.issue?.key === state.activeIssueKey
          ? (state.issue.fields?.attachment || [])
          : []
        ).map((a) => [a.id, a]),
      ),
    };

    const targetIssueKey = snapshot.issueKey;
    if (!targetIssueKey || (botSubmittingByIssue.get(targetIssueKey) || 0) > 0) return null;
    if (!snapshot.botName) {
      setToast('error', '请先选择要委派的 Orca Bot。');
      return null;
    }

    const confirmedLarge = options.confirmedLarge === true;

    // Pre-check if any selected un-downloaded attachment exceeds autoConfirm limit
    if (!confirmedLarge) {
      for (const attId of snapshot.attachmentIds) {
        const cacheKey = `${targetIssueKey}:${attId}`;
        if (!state.downloadedByAttachment[cacheKey]) {
          const att = snapshot.attachmentsById.get(attId);
          if (att && isLargeAttachment(att.size, state.settings.attachmentAutoConfirmMb)) {
            if (isViewingDetailIssue(targetIssueKey)) {
              state.confirmDialog = {
                issueKey: targetIssueKey,
                attachment: att,
                afterConfirm: 'botAnalyze',
                botSnapshot: snapshot,
              };
              emit();
            }
            return null;
          }
        }
      }
    }

    setIssueBotStatus(targetIssueKey, 1, '');
    emit();

    try {
      const downloadedIds = [];
      for (const attId of snapshot.attachmentIds) {
        const cacheKey = `${targetIssueKey}:${attId}`;
        let record = state.downloadedByAttachment[cacheKey];
        if (!record) {
          const att = snapshot.attachmentsById.get(attId);
          setIssueBotStatus(targetIssueKey, 0, `正在准备附件 ${att?.filename || attId}…`);
          if (isActiveDetailIssue(targetIssueKey)) emit();
          record = await downloadAttachment(attId, {
            issueKey: targetIssueKey,
            attachment: att,
            confirmed: confirmedLarge,
            afterConfirm: 'botAnalyze',
            botSnapshot: snapshot,
            silent: true,
          });
          if (!record) {
            return null;
          }
        }
        downloadedIds.push(record.id);
      }

      setIssueBotStatus(targetIssueKey, 0, `正在发送给 ${snapshot.botName} 分析…`);
      if (isActiveDetailIssue(targetIssueKey)) emit();

      const payload = {
        issueKey: targetIssueKey,
        botName: snapshot.botName,
        type: snapshot.botMode,
        attachmentIds: downloadedIds,
      };
      if (snapshot.question) {
        payload.question = snapshot.question;
      }

      const job = await bridge.analyzeIssueWithBot(payload);
      if (upsertBotJob(job)) {
        state.activeJobId = job.id;
      }
      setToast('success', `已将 ${targetIssueKey} 提交给 ${snapshot.botName} 分析`);
      return job;
    } catch (error) {
      setToast('error', handleRpcError(error, `提交 ${targetIssueKey} Bot 分析失败`));
      return null;
    } finally {
      setIssueBotStatus(targetIssueKey, -1, '');
      emit();
    }
  }

  async function refreshBotJob(jobId) {
    const requestedIssueKey = state.activeIssueKey;
    if (!jobId || !requestedIssueKey) return null;
    try {
      const job = await bridge.getBotJob(jobId);
      if (job?.issueKey === requestedIssueKey && upsertBotJob(job)) {
        emit();
      }
      return job;
    } catch (error) {
      setToast('error', error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  async function openBotChat(jobId) {
    if (!jobId) return null;
    try {
      const res = await bridge.openBotChat(jobId);
      setToast('info', '已在 Orca 中打开对应 Bot 会话');
      return res;
    } catch (error) {
      setToast('error', error instanceof Error ? error.message : String(error));
      return null;
    }
  }

  function fillCommentFromJob(jobId) {
    const targetIssueKey = state.activeIssueKey;
    if (!targetIssueKey) return false;
    const job = state.botJobs.find((j) => j.id === jobId);
    if (!job || !job.result || (job.issueKey && job.issueKey !== targetIssueKey)) return false;
    const block = `[Orca Bot · ${job.botName} 分析结论]\n${job.result.trim()}`;
    const nextDraft = state.commentDraft.trim()
      ? `${state.commentDraft.trim()}\n\n${block}`
      : block;
    state.commentDraft = nextDraft;
    commentDraftsByIssue.set(targetIssueKey, nextDraft);
    focusCommentRequested = true;
    setToast('info', '已填入评论输入框，请确认后点击“发布评论”');
    return true;
  }

  // --- Comment Actions ---

  function setCommentDraft(text, options = {}) {
    const normalized = String(text ?? '');
    state.commentDraft = normalized;
    if (state.activeIssueKey) {
      commentDraftsByIssue.set(state.activeIssueKey, normalized);
    }
    if (!options.silent) emit();
  }

  function setIssueCommentSubmitting(issueKey, delta) {
    const nextCount = Math.max(0, (commentSubmittingByIssue.get(issueKey) || 0) + delta);
    if (nextCount > 0) {
      commentSubmittingByIssue.set(issueKey, nextCount);
    } else {
      commentSubmittingByIssue.delete(issueKey);
    }
    if (isActiveDetailIssue(issueKey)) {
      state.commentSubmitting = nextCount > 0;
    }
  }

  async function submitComment() {
    const targetIssueKey = state.activeIssueKey;
    if (!targetIssueKey || (commentSubmittingByIssue.get(targetIssueKey) || 0) > 0) {
      return null;
    }
    const submittedRawDraft = state.commentDraft;
    const body = submittedRawDraft.trim();
    if (!body) {
      setToast('error', '评论内容不能为空。');
      return null;
    }

    commentDraftsByIssue.set(targetIssueKey, submittedRawDraft);
    setIssueCommentSubmitting(targetIssueKey, 1);
    emit();

    try {
      const created = await bridge.addComment(targetIssueKey, body);

      // Only clear targetIssueKey's stored draft if it wasn't modified after submit
      if (commentDraftsByIssue.get(targetIssueKey) === submittedRawDraft) {
        commentDraftsByIssue.delete(targetIssueKey);
      }

      // Append comment to current detail issue ONLY when still viewing targetIssueKey
      if (isActiveDetailIssue(targetIssueKey)) {
        state.commentDraft = commentDraftsByIssue.get(targetIssueKey) ?? '';
        if (state.issue?.key === targetIssueKey && state.issue.fields) {
          const existing = Array.isArray(state.issue.fields.comment?.comments)
            ? state.issue.fields.comment.comments
            : [];
          state.issue = {
            ...state.issue,
            fields: {
              ...state.issue.fields,
              comment: {
                ...(state.issue.fields.comment || {}),
                comments: [...existing, created],
              },
            },
          };
        }
      }

      // Keep cached list entry for targetIssueKey consistent if it carries comments
      const listIdx = state.issues.findIndex((item) => item.key === targetIssueKey);
      if (listIdx >= 0 && state.issues[listIdx]?.fields?.comment?.comments) {
        if (state.issue?.key === targetIssueKey) {
          state.issues[listIdx] = state.issue;
        } else {
          const targetItem = state.issues[listIdx];
          state.issues[listIdx] = {
            ...targetItem,
            fields: {
              ...targetItem.fields,
              comment: {
                ...targetItem.fields.comment,
                comments: [...targetItem.fields.comment.comments, created],
              },
            },
          };
        }
      }

      setToast('success', `评论已发布到 ${targetIssueKey}`);
      return created;
    } catch (error) {
      setToast('error', handleRpcError(error, `发布 ${targetIssueKey} 评论失败`));
      return null;
    } finally {
      setIssueCommentSubmitting(targetIssueKey, -1);
      emit();
    }
  }

  function dispose() {
    cancelEditorOpen();
    while (disposables.length > 0) {
      try {
        disposables.pop()?.dispose();
      } catch {
        // Ignore cleanup errors
      }
    }
    listeners.clear();
  }

  return {
    state,
    subscribe,
    bootstrap,
    dispose,
    consumeFocusCommentRequest,
    dismissToast,

    // Auth & Settings
    setDrawerOpen,
    refreshSettingsAndAuth,
    saveCredentials,
    testConnection,
    clearCredentials,
    loadEditorPreferences,
    updateEditorPreferenceDraft,
    saveEditorPreferences,

    // List
    selectPreset,
    setJql,
    setMaxResults,
    searchIssues,
    nextPage,
    prevPage,
    openIssue,
    backToList,

    // Custom Editor
    loadEditorDocument,

    // Detail & Attachments
    openInEditorTab,
    openIssueInBrowser,
    downloadAttachment,
    confirmLargeAttachmentDownload,
    cancelConfirmDialog,
    openSaveAsDialog,
    updateSaveAsDestination,
    closeSaveAsDialog,
    confirmSaveAs,

    // Orca Bot Analysis
    loadBots,
    setSelectedBot,
    setBotInstruction,
    setBotMode,
    toggleBotAttachment,
    selectAllBotAttachments,
    clearAllBotAttachments,
    selectActiveJob,
    submitBotAnalysis,
    refreshBotJob,
    openBotChat,
    fillCommentFromJob,

    // Comments
    setCommentDraft,
    submitComment,
  };
}
