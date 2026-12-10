/**
 * Shared DOM View Renderer & Controller for both Sidebar Panel and Custom Editor.
 * Strictly zero innerHTML on dynamic data; zero external CDN dependencies.
 */

import {
  JQL_PRESETS,
  classifyPriorityTone,
  classifyStatusTone,
  extractBotSpecialty,
  formatAuthModeLabel,
  formatBytes,
  formatDateTime,
  formatRelativeTime,
  isLargeAttachment,
} from './format.js';
import { createIcon } from './icons.js';
import { createOrcaBridge } from './rpc.js';
import { renderRichTextNodes } from './sanitize.js';
import { createJiraStore } from './store.js';

const BOT_PROMPT_SUGGESTIONS = [
  '请重点排查充电/音频/内核 panic 原因，定位首个异常栈',
  '梳理附件日志中的异常时间线与关键报错模块',
  '分析根因并给出修复方案与回归验证建议',
];

function createEl(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function createButton(doc, { label, icon, className = 'btn', title, focusKey, disabled = false, onClick }) {
  const btn = createEl(doc, 'button', className);
  btn.type = 'button';
  if (title) btn.title = title;
  if (focusKey) btn.dataset.focus = focusKey;
  btn.disabled = Boolean(disabled);
  if (icon) btn.appendChild(createIcon(icon, doc));
  if (label) btn.appendChild(doc.createTextNode(label));
  if (typeof onClick === 'function') {
    btn.addEventListener('click', onClick);
  }
  return btn;
}

async function copyTextToClipboard(text, doc) {
  if (!text) return false;
  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const area = doc.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    doc.body.appendChild(area);
    area.select();
    const copied = doc.execCommand('copy');
    area.remove();
    return Boolean(copied);
  } catch {
    return false;
  }
}

function formatJobStateMeta(state) {
  switch (state) {
    case 'sending':
      return { label: '发送中…', cls: 'is-configured' };
    case 'running':
      return { label: 'Bot 分析中…', cls: 'is-configured' };
    case 'completed':
      return { label: '分析完成', cls: 'is-connected' };
    case 'failed':
      return { label: '分析失败', cls: 'is-expired' };
    case 'unknown':
    default:
      return { label: '投递状态待确认', cls: 'is-memory' };
  }
}

/**
 * Mounts the XiaoMi Jira UI inside `root` for `mode` ('panel' | 'editor').
 */
export function mountJiraApp({
  root,
  mode = 'panel',
  bridge = createOrcaBridge(),
  document: doc = globalThis.document,
} = {}) {
  if (!root || !doc) {
    throw new Error('Root element and Document are required to mount UI');
  }

  root.classList.add(`mode-${mode}`);
  const store = createJiraStore({ bridge, mode });

  // Ephemeral local draft for open Auth Drawer inputs only; wiped on save/clear/close.
  const secretDraft = {
    patToken: '',
    casPassword: '',
    casAppKey: '',
  };
  let previousView = store.state.view;
  let isComposing = false;
  let pendingRender = false;

  function wipeSecretDraft() {
    secretDraft.patToken = '';
    secretDraft.casPassword = '';
    secretDraft.casAppKey = '';
  }

  function captureViewContext() {
    const active = doc.activeElement;
    const scrollEl = root.querySelector('.workspace-scroll');
    return {
      focusKey: active?.dataset?.focus || '',
      selStart: typeof active?.selectionStart === 'number' ? active.selectionStart : null,
      selEnd: typeof active?.selectionEnd === 'number' ? active.selectionEnd : null,
      scrollTop: scrollEl ? scrollEl.scrollTop : 0,
    };
  }

  function restoreViewContext(ctx) {
    const scrollEl = root.querySelector('.workspace-scroll');
    const viewChanged = previousView !== store.state.view;
    previousView = store.state.view;

    if (scrollEl) {
      if (viewChanged && store.state.view === 'list') {
        scrollEl.scrollTop = store.state.listScrollTop || 0;
      } else if (viewChanged && store.state.view === 'detail') {
        scrollEl.scrollTop = 0;
      } else {
        scrollEl.scrollTop = ctx.scrollTop;
      }
    }

    if (store.consumeFocusCommentRequest()) {
      const commentBox = root.querySelector('[data-focus="comment-input"]');
      if (commentBox) {
        commentBox.focus();
        commentBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
    }

    if (ctx.focusKey) {
      const target = [...root.querySelectorAll('[data-focus]')].find(
        (el) => el.dataset.focus === ctx.focusKey,
      );
      if (target && typeof target.focus === 'function') {
        target.focus({ preventScroll: true });
        if (ctx.selStart !== null && typeof target.setSelectionRange === 'function') {
          try {
            target.setSelectionRange(ctx.selStart, ctx.selEnd ?? ctx.selStart);
          } catch {
            // Some input types don't support setSelectionRange
          }
        }
      }
    }
  }

  // --- Section Builders ---

  function renderTopBar(state) {
    const header = createEl(doc, 'header', 'topbar');

    const brand = createEl(doc, 'div', 'brand-group');
    const logo = createEl(doc, 'img', 'brand-logo');
    logo.src = '../assets/icon.svg';
    logo.alt = 'XiaoMi Jira';
    brand.appendChild(logo);

    const titles = createEl(doc, 'div', 'brand-titles');
    titles.appendChild(createEl(doc, 'span', 'brand-name', 'XiaoMi Jira'));
    const subText = mode === 'editor'
      ? (state.activeIssueKey ? `大屏视图 · ${state.activeIssueKey}` : 'Custom Editor 大屏视图')
      : '问题追踪与 Orca Bot 协同';
    titles.appendChild(createEl(doc, 'span', 'brand-subtitle', subText));
    brand.appendChild(titles);

    const right = createEl(doc, 'div', 'topbar-right');

    // Connection status pill
    const statusPill = createEl(doc, 'span', 'status-pill');
    const dot = createEl(doc, 'span', 'status-dot');
    statusPill.appendChild(dot);

    const userLabel = state.connectedUser?.displayName || state.connectedUser?.name || '';
    if (state.connectionState === 'connected') {
      statusPill.classList.add('is-connected');
      statusPill.appendChild(doc.createTextNode(userLabel ? `已连接 · ${userLabel}` : '已连接'));
    } else if (state.connectionState === 'expired') {
      statusPill.classList.add('is-expired');
      statusPill.appendChild(doc.createTextNode('会话过期'));
    } else if (state.connectionState === 'configured') {
      statusPill.classList.add('is-configured');
      statusPill.appendChild(doc.createTextNode('凭证已就绪'));
    } else if (state.connectionState === 'loading') {
      statusPill.classList.add('is-unconfigured');
      statusPill.appendChild(doc.createTextNode('检查连接…'));
    } else {
      statusPill.classList.add('is-unconfigured');
      statusPill.appendChild(doc.createTextNode('未配置'));
    }
    right.appendChild(statusPill);

    // Memory-only persistence warning badge
    if (state.authStatus?.persistence === 'memory') {
      const memPill = createEl(doc, 'span', 'status-pill is-memory');
      memPill.title = '当前系统未启用加密密钥环，凭证仅保存在内存中，重启 Orca 后需重新填写';
      memPill.textContent = '仅内存模式';
      right.appendChild(memPill);
    }

    const authBtn = createButton(doc, {
      label: '连接与凭证',
      icon: 'key',
      className: 'btn btn-sm',
      focusKey: 'open-auth-drawer',
      onClick: () => store.setDrawerOpen(!state.drawerOpen),
    });
    authBtn.setAttribute('aria-expanded', String(state.drawerOpen));
    right.appendChild(authBtn);

    header.appendChild(brand);
    header.appendChild(right);
    return header;
  }

  function renderToast(state) {
    if (!state.toast) return null;
    const bar = createEl(doc, 'div', `toast-bar is-${state.toast.kind}`);
    bar.setAttribute('role', 'status');
    bar.appendChild(createEl(doc, 'span', '', state.toast.message));
    bar.appendChild(
      createButton(doc, {
        icon: 'close',
        className: 'btn-icon',
        title: '关闭提示',
        onClick: () => store.dismissToast(),
      }),
    );
    return bar;
  }

  function renderEditorPreferences(state) {
    const section = createEl(doc, 'section', 'settings-summary-box');
    section.appendChild(createEl(doc, 'h3', 'field-label', '大屏 Editor 偏好设置'));
    const draft = state.editorPreferenceDraft;
    const disabled = state.editorPreferencesLoading || state.editorPreferencesSaving;
    const label = createEl(doc, 'label', 'field-label', '默认大屏工作区');
    label.htmlFor = 'editor-workspace';
    section.appendChild(label);
    const select = createEl(doc, 'select', 'input');
    select.id = 'editor-workspace';
    select.dataset.focus = 'editor-workspace';
    select.disabled = disabled;
    const addOption = (value, text) => {
      const option = createEl(doc, 'option', '', text);
      option.value = value;
      select.appendChild(option);
    };
    addOption('', '跟随当前激活工作区（默认）');
    for (const workspace of state.workspaces) {
      addOption(workspace.id, `${workspace.name}${workspace.isActive ? '（当前）' : ''} · ${workspace.path}`);
    }
    if (draft.workspaceSelection && draft.workspaceSelection !== '__custom__'
      && !state.workspaces.some((workspace) => workspace.id === draft.workspaceSelection)) {
      addOption(draft.workspaceSelection, `已保存的工作区：${draft.workspaceSelection}`);
    }
    addOption('__custom__', '自定义本地目录路径…');
    select.value = draft.workspaceSelection;
    select.addEventListener('change', () => {
      store.updateEditorPreferenceDraft({ workspaceSelection: select.value });
    });
    section.appendChild(select);
    if (draft.workspaceSelection === '__custom__') {
      const pathLabel = createEl(doc, 'label', 'field-label', '本地目录绝对路径');
      pathLabel.htmlFor = 'editor-workspace-path';
      section.appendChild(pathLabel);
      const input = createEl(doc, 'input', 'input');
      input.id = 'editor-workspace-path';
      input.dataset.focus = 'editor-workspace-path';
      input.type = 'text';
      input.placeholder = '/data/LinDoo/jira-views';
      input.value = draft.customPath;
      input.disabled = disabled;
      input.addEventListener('input', () => {
        store.updateEditorPreferenceDraft({ customPath: input.value }, { silent: true });
      });
      section.appendChild(input);
    }
    const clickLabel = createEl(doc, 'label', 'checkbox-label');
    const checkbox = createEl(doc, 'input');
    checkbox.type = 'checkbox';
    checkbox.dataset.focus = 'click-issue-opens-editor';
    checkbox.checked = draft.clickIssueOpensEditor;
    checkbox.disabled = disabled;
    checkbox.addEventListener('change', () => {
      store.updateEditorPreferenceDraft({ clickIssueOpensEditor: checkbox.checked });
    });
    clickLabel.appendChild(checkbox);
    clickLabel.appendChild(doc.createTextNode('点击列表项直接打开中间 Editor Tab'));
    section.appendChild(clickLabel);
    if (state.editorPreferencesLoading) section.appendChild(createEl(doc, 'p', 'field-hint', '正在读取大屏偏好…'));
    if (state.workspacesError) section.appendChild(createEl(doc, 'p', 'field-hint', state.workspacesError));
    if (state.editorPreferencesError) {
      const error = createEl(doc, 'p', 'field-hint', state.editorPreferencesError);
      error.setAttribute('role', 'alert');
      section.appendChild(error);
    }
    section.appendChild(createButton(doc, {
      label: state.editorPreferencesSaving ? '保存中…' : '保存大屏偏好',
      icon: 'save',
      className: 'btn btn-primary',
      focusKey: 'save-editor-preferences',
      disabled,
      onClick: () => void store.saveEditorPreferences(),
    }));
    return section;
  }

  function renderAuthDrawer(state) {
    if (!state.drawerOpen) return null;
    const backdrop = createEl(doc, 'div', 'drawer-backdrop');
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        wipeSecretDraft();
        store.setDrawerOpen(false);
      }
    });

    const panel = createEl(doc, 'aside', 'drawer-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '连接与凭证设置');

    const header = createEl(doc, 'div', 'drawer-header');
    const title = createEl(doc, 'h2', 'drawer-title');
    title.appendChild(createIcon('shield', doc));
    title.appendChild(doc.createTextNode('Jira 连接与安全凭证'));
    header.appendChild(title);
    header.appendChild(
      createButton(doc, {
        icon: 'close',
        className: 'btn-icon',
        title: '关闭抽屉',
        focusKey: 'close-auth-drawer',
        onClick: () => {
          wipeSecretDraft();
          store.setDrawerOpen(false);
        },
      }),
    );
    panel.appendChild(header);

    const body = createEl(doc, 'div', 'drawer-body');

    // 1. Non-sensitive settings summary
    const summaryBox = createEl(doc, 'section', 'settings-summary-box');
    summaryBox.appendChild(createEl(doc, 'strong', 'field-label', '当前非敏感连接配置摘要'));

    const s = state.settings;
    const authMode = state.authStatus?.authMode || s.authMode;
    const summaryEntries = [
      ['jiraUrl', s.jiraUrl || '（未设置）'],
      ['casUrl', s.casUrl || '（默认网关）'],
      ['authMode', `${authMode}（${formatAuthModeLabel(authMode)}）`],
      ['casUsername', s.casUsername || '（未设置）'],
      ['casAppId', s.casAppId || '（未设置）'],
      ['大附件确认阈值', `${s.attachmentAutoConfirmMb} MB`],
    ];
    for (const [label, val] of summaryEntries) {
      const row = createEl(doc, 'div', 'summary-kv');
      row.appendChild(createEl(doc, 'span', '', label));
      row.appendChild(createEl(doc, 'code', '', String(val)));
      summaryBox.appendChild(row);
    }

    const settingHint = createEl(
      doc,
      'p',
      'field-hint',
      '提示：可在 Orca「设置 → 插件 → XiaoMi Jira Task」中修改 jiraUrl / casUrl / casUsername / casAppId / authMode。',
    );
    settingHint.style.margin = '4px 0 0';
    summaryBox.appendChild(settingHint);
    body.appendChild(summaryBox);
    body.appendChild(renderEditorPreferences(state));

    // 2. Stored Secret Presence Badges (never echo plaintext)
    const status = state.authStatus;
    const presenceRow = createEl(doc, 'div', 'chip-row');
    const items = [
      ['PAT Token', status?.hasPatToken],
      ['CAS 密码', status?.hasCasPassword],
      ['CAS App Key', status?.hasCasAppKey],
    ];
    for (const [name, present] of items) {
      const badge = createEl(
        doc,
        'span',
        `badge ${present ? 'badge-status-done' : 'badge-status-todo'}`,
        `${name}：${present ? '已存储' : '未配置'}`,
      );
      presenceRow.appendChild(badge);
    }
    if (status?.persistence === 'memory') {
      presenceRow.appendChild(
        createEl(doc, 'span', 'badge badge-prio-high', '存储后端：仅内存模式'),
      );
    } else if (status?.persistence === 'encrypted') {
      presenceRow.appendChild(
        createEl(doc, 'span', 'badge badge-status-done', '存储后端：加密密钥环'),
      );
    }
    body.appendChild(presenceRow);

    // 3. Masked Credential Inputs (never echo stored values)
    const fields = [
      {
        key: 'patToken',
        focus: 'cred-pat',
        label: 'PAT Token（Jira 个人访问令牌）',
        placeholder: status?.hasPatToken ? '已安全保存，输入新值可覆盖（永不回显明文）' : '输入 Jira Personal Access Token',
      },
      {
        key: 'casPassword',
        focus: 'cred-cas-pwd',
        label: 'CAS 密码（小米内网统一认证密码）',
        placeholder: status?.hasCasPassword ? '已安全保存，输入新值可覆盖（永不回显明文）' : '输入 CAS 账号密码',
      },
      {
        key: 'casAppKey',
        focus: 'cred-cas-key',
        label: 'CAS App Key（网关应用密钥）',
        placeholder: status?.hasCasAppKey ? '已安全保存，输入新值可覆盖（永不回显明文）' : '输入 CAS App Key',
      },
    ];

    for (const f of fields) {
      const group = createEl(doc, 'div', 'field-group');
      const label = createEl(doc, 'label', 'field-label', f.label);
      label.htmlFor = f.focus;
      const input = createEl(doc, 'input', 'input');
      input.type = 'password';
      input.id = f.focus;
      input.dataset.focus = f.focus;
      input.autocomplete = 'new-password';
      input.spellcheck = false;
      input.placeholder = f.placeholder;
      input.value = secretDraft[f.key];
      input.disabled = state.authWorking;
      input.addEventListener('input', () => {
        secretDraft[f.key] = input.value;
      });
      group.appendChild(label);
      group.appendChild(input);
      body.appendChild(group);
    }

    // 4. Action Buttons
    const actions = createEl(doc, 'div', 'drawer-actions');
    actions.appendChild(
      createButton(doc, {
        label: state.authWorking ? '处理中…' : '保存凭证',
        icon: 'save',
        className: 'btn btn-primary',
        focusKey: 'btn-save-creds',
        disabled: state.authWorking,
        onClick: async () => {
          const snapshot = { ...secretDraft };
          wipeSecretDraft();
          await store.saveCredentials(snapshot);
        },
      }),
    );
    actions.appendChild(
      createButton(doc, {
        label: '测试连接',
        icon: 'refresh',
        className: 'btn',
        focusKey: 'btn-test-conn',
        disabled: state.authWorking,
        onClick: () => void store.testConnection(),
      }),
    );
    actions.appendChild(
      createButton(doc, {
        label: '清除凭证',
        icon: 'trash',
        className: 'btn btn-danger',
        focusKey: 'btn-clear-creds',
        disabled: state.authWorking,
        onClick: async () => {
          wipeSecretDraft();
          await store.clearCredentials();
        },
      }),
    );
    body.appendChild(actions);

    // 5. CAS / PAT Diagnostic Result Box
    if (state.diagnostic.title || state.diagnostic.details) {
      const diagClass =
        state.diagnostic.kind === 'ok'
          ? 'is-ok'
          : state.diagnostic.kind === 'error'
            ? 'is-error'
            : state.diagnostic.kind === 'testing'
              ? 'is-testing'
              : '';
      const diag = createEl(doc, 'div', `diagnostic-box ${diagClass}`.trim());
      if (state.diagnostic.title) {
        const strong = createEl(doc, 'strong', '', state.diagnostic.title);
        diag.appendChild(strong);
      }
      if (state.diagnostic.details) {
        const p = createEl(doc, 'div', '', state.diagnostic.details);
        p.style.marginTop = '4px';
        diag.appendChild(p);
      }
      body.appendChild(diag);
    }

    panel.appendChild(body);
    backdrop.appendChild(panel);
    return backdrop;
  }

  function renderIssueBadges(issue) {
    const wrap = createEl(doc, 'div', 'issue-badges');
    wrap.appendChild(createEl(doc, 'span', 'issue-key', issue.key));

    const typeName = issue.fields?.issuetype?.name;
    if (typeName) {
      wrap.appendChild(createEl(doc, 'span', 'badge', String(typeName)));
    }

    const prioName = issue.fields?.priority?.name;
    if (prioName) {
      const prioTone = classifyPriorityTone(prioName);
      wrap.appendChild(
        createEl(doc, 'span', `badge badge-prio-${prioTone}`, String(prioName)),
      );
    }

    const status = issue.fields?.status;
    if (status?.name) {
      const statusTone = classifyStatusTone(status);
      wrap.appendChild(
        createEl(doc, 'span', `badge badge-status-${statusTone}`, String(status.name)),
      );
    }
    return wrap;
  }

  function renderIssueListView(state) {
    const container = createEl(doc, 'div', 'list-shell');

    // 1. Filter Panel (Preset Chips + Editable JQL + Refresh)
    const filterCard = createEl(doc, 'section', 'filter-panel');
    const chips = createEl(doc, 'div', 'chip-row');
    const chipButtons = new Map();
    for (const preset of JQL_PRESETS) {
      const chip = createButton(doc, {
        label: preset.label,
        className: `chip ${state.activePreset === preset.id ? 'is-active' : ''}`.trim(),
        focusKey: `preset-${preset.id}`,
        disabled: state.listLoading,
        onClick: () => void store.selectPreset(preset.id),
      });
      chip.setAttribute('aria-pressed', String(state.activePreset === preset.id));
      chipButtons.set(preset.id, chip);
      chips.appendChild(chip);
    }
    filterCard.appendChild(chips);

    const jqlForm = createEl(doc, 'form', 'jql-bar');
    const jqlInput = createEl(doc, 'input', 'input jql-input');
    jqlInput.type = 'text';
    jqlInput.value = state.jql;
    jqlInput.placeholder = '输入 JQL 查询语句，如 project = MIUI ORDER BY updated DESC';
    jqlInput.setAttribute('aria-label', 'JQL 查询语句');
    jqlInput.dataset.focus = 'jql-input';
    jqlInput.addEventListener('input', () => {
      store.setJql(jqlInput.value, { silent: true });
      for (const [id, btn] of chipButtons.entries()) {
        const active = store.state.activePreset === id;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    });
    jqlForm.addEventListener('submit', (e) => {
      e.preventDefault();
      void store.searchIssues({ startAt: 0 });
    });

    jqlForm.appendChild(jqlInput);
    jqlForm.appendChild(
      createButton(doc, {
        label: state.listLoading ? '查询中' : '刷新',
        icon: 'refresh',
        className: 'btn btn-primary',
        focusKey: 'btn-search-jql',
        disabled: state.listLoading,
        onClick: () => void store.searchIssues({ startAt: 0 }),
      }),
    );
    filterCard.appendChild(jqlForm);
    container.appendChild(filterCard);

    // 2. Unconfigured Welcome State
    if (state.connectionState === 'unconfigured' && !state.listLoading && state.issues.length === 0 && !state.listError) {
      const empty = createEl(doc, 'div', 'empty-state');
      empty.appendChild(createIcon('key', doc));
      empty.appendChild(createEl(doc, 'h3', '', '尚未配置 Jira 认证凭证'));
      empty.appendChild(
        createEl(
          doc,
          'p',
          '',
          '请先在 Orca 插件设置中填写 jiraUrl，并点击右上角“连接与凭证”录入 PAT Token 与 CAS 凭证。',
        ),
      );
      empty.appendChild(
        createButton(doc, {
          label: '打开连接与凭证抽屉',
          icon: 'key',
          className: 'btn btn-primary',
          onClick: () => store.setDrawerOpen(true),
        }),
      );
      container.appendChild(empty);
      return container;
    }

    // 3. Error Banner
    if (state.listError) {
      const errBox = createEl(doc, 'div', 'error-banner');
      errBox.setAttribute('role', 'alert');
      errBox.appendChild(createEl(doc, 'div', '', state.listError));
      const errActions = createEl(doc, 'div', 'chip-row');
      errActions.appendChild(
        createButton(doc, {
          label: '重试查询',
          icon: 'refresh',
          className: 'btn btn-sm',
          onClick: () => void store.searchIssues(),
        }),
      );
      errActions.appendChild(
        createButton(doc, {
          label: '检查连接与凭证',
          icon: 'key',
          className: 'btn btn-sm',
          onClick: () => store.setDrawerOpen(true),
        }),
      );
      errBox.appendChild(errActions);
      container.appendChild(errBox);
    }

    // 4. Pagination & Summary Bar
    const hasPrev = state.startAt > 0;
    const hasNext = state.startAt + state.maxResults < state.total;
    const rangeStart = state.total === 0 ? 0 : state.startAt + 1;
    const rangeEnd = Math.min(state.total, state.startAt + state.issues.length);

    const buildPaginationBar = (suffix) => {
      const bar = createEl(doc, 'div', 'list-meta-bar');
      bar.appendChild(
        createEl(
          doc,
          'span',
          '',
          state.listLoading
            ? '正在加载 Issue 列表…'
            : `共 ${state.total} 条 · 显示 ${rangeStart}–${rangeEnd}`,
        ),
      );
      const pager = createEl(doc, 'div', 'pagination-controls');
      const sizeSelect = createEl(doc, 'select', 'select');
      sizeSelect.style.width = 'auto';
      sizeSelect.style.padding = '2px 6px';
      sizeSelect.style.fontSize = '11.5px';
      sizeSelect.setAttribute('aria-label', '每页条数');
      sizeSelect.dataset.focus = `page-size-${suffix}`;
      sizeSelect.disabled = state.listLoading;
      for (const sz of [10, 20, 50]) {
        const opt = doc.createElement('option');
        opt.value = String(sz);
        opt.textContent = `${sz} 条/页`;
        sizeSelect.appendChild(opt);
      }
      sizeSelect.value = String([10, 20, 50].includes(state.maxResults) ? state.maxResults : 20);
      sizeSelect.addEventListener('change', () => {
        void store.setMaxResults(Number(sizeSelect.value));
      });
      pager.appendChild(sizeSelect);
      pager.appendChild(
        createButton(doc, {
          label: '上一页',
          icon: 'chevronLeft',
          className: 'btn btn-sm',
          focusKey: `page-prev-${suffix}`,
          disabled: state.listLoading || !hasPrev,
          onClick: () => void store.prevPage(),
        }),
      );
      pager.appendChild(
        createButton(doc, {
          label: '下一页',
          icon: 'chevronRight',
          className: 'btn btn-sm',
          focusKey: `page-next-${suffix}`,
          disabled: state.listLoading || !hasNext,
          onClick: () => void store.nextPage(),
        }),
      );
      bar.appendChild(pager);
      return bar;
    };

    container.appendChild(buildPaginationBar('top'));

    // 5. Issue Cards
    if (!state.listLoading && state.issues.length === 0 && !state.listError) {
      const empty = createEl(doc, 'div', 'empty-state');
      empty.appendChild(createIcon('search', doc));
      empty.appendChild(createEl(doc, 'h3', '', '没有匹配的 Jira Issue'));
      empty.appendChild(createEl(doc, 'p', '', '尝试切换快捷筛选或修改 JQL 查询条件。'));
      container.appendChild(empty);
      return container;
    }

    const listEl = createEl(doc, 'div', 'issue-list');
    listEl.setAttribute('role', 'list');

    for (const issue of state.issues) {
      const row = createEl(doc, 'button', 'issue-row');
      row.type = 'button';
      row.setAttribute('role', 'listitem');
      row.dataset.focus = `issue-row-${issue.key}`;
      row.addEventListener('click', () => {
        const scrollTop = root.querySelector('.workspace-scroll')?.scrollTop ?? 0;
        void store.openIssue(issue.key, { scrollTop });
      });

      const top = createEl(doc, 'div', 'issue-row-top');
      top.appendChild(renderIssueBadges(issue));

      const updatedStr = issue.fields?.updated;
      if (updatedStr) {
        const timeEl = createEl(doc, 'time', 'field-hint', formatRelativeTime(updatedStr));
        timeEl.title = `更新时间：${formatDateTime(updatedStr)}`;
        top.appendChild(timeEl);
      }
      row.appendChild(top);

      row.appendChild(
        createEl(doc, 'h3', 'issue-row-summary', issue.fields?.summary || '（无标题）'),
      );

      const foot = createEl(doc, 'div', 'issue-row-foot');
      const assigneeName =
        issue.fields?.assignee?.displayName ||
        issue.fields?.assignee?.name ||
        '未分配';
      foot.appendChild(createEl(doc, 'span', '', `经办人：${assigneeName}`));

      const attachments = Array.isArray(issue.fields?.attachment) ? issue.fields.attachment : [];
      const attStat = createEl(doc, 'span', 'issue-row-stat');
      attStat.appendChild(createIcon('paperclip', doc));
      attStat.appendChild(doc.createTextNode(`${attachments.length} 附件`));
      foot.appendChild(attStat);

      row.appendChild(foot);
      listEl.appendChild(row);
    }

    container.appendChild(listEl);

    if (state.issues.length >= 8) {
      const bottomBar = buildPaginationBar('bottom');
      bottomBar.style.marginTop = '10px';
      container.appendChild(bottomBar);
    }

    return container;
  }

  // --- Detail Sub-Cards ---

  function renderMetadataCard(issue) {
    const card = createEl(doc, 'section', 'card');
    card.appendChild(createEl(doc, 'h2', 'card-title', '元信息'));

    const f = issue.fields || {};
    const grid = createEl(doc, 'div', 'meta-grid');
    const items = [
      ['经办人 (Assignee)', f.assignee?.displayName || f.assignee?.name || '未分配'],
      ['报告人 (Reporter)', f.reporter?.displayName || f.reporter?.name || '未知'],
      ['创建时间', formatDateTime(f.created)],
      ['更新时间', formatDateTime(f.updated)],
    ];
    for (const [label, value] of items) {
      const item = createEl(doc, 'div', 'meta-item');
      item.appendChild(createEl(doc, 'span', 'meta-label', label));
      item.appendChild(createEl(doc, 'span', 'meta-value', value));
      grid.appendChild(item);
    }
    card.appendChild(grid);

    const labels = Array.isArray(f.labels) ? f.labels.filter(Boolean) : [];
    const components = Array.isArray(f.components)
      ? f.components.map((c) => (typeof c === 'string' ? c : c?.name)).filter(Boolean)
      : [];

    const tagsBlock = createEl(doc, 'div', 'meta-grid');
    const labelWrap = createEl(doc, 'div', 'meta-item');
    labelWrap.appendChild(createEl(doc, 'span', 'meta-label', '标签 (Labels)'));
    if (labels.length > 0) {
      const tagList = createEl(doc, 'div', 'tag-list');
      for (const lb of labels) tagList.appendChild(createEl(doc, 'span', 'badge', String(lb)));
      labelWrap.appendChild(tagList);
    } else {
      labelWrap.appendChild(createEl(doc, 'span', 'field-hint', '无'));
    }
    tagsBlock.appendChild(labelWrap);

    const compWrap = createEl(doc, 'div', 'meta-item');
    compWrap.appendChild(createEl(doc, 'span', 'meta-label', '模块 (Components)'));
    if (components.length > 0) {
      const compList = createEl(doc, 'div', 'tag-list');
      for (const cp of components) compList.appendChild(createEl(doc, 'span', 'badge', String(cp)));
      compWrap.appendChild(compList);
    } else {
      compWrap.appendChild(createEl(doc, 'span', 'field-hint', '无'));
    }
    tagsBlock.appendChild(compWrap);

    card.appendChild(tagsBlock);
    return card;
  }

  function renderDescriptionCard(issue) {
    const card = createEl(doc, 'section', 'card');
    card.appendChild(createEl(doc, 'h2', 'card-title', '问题描述 (Description)'));
    card.appendChild(
      renderRichTextNodes(issue.fields?.description, {
        document: doc,
        emptyText: '该 Issue 暂无描述内容。',
        onOpenUrl: (url) => void bridge.openExternal(url),
      }),
    );
    return card;
  }

  function renderAttachmentsCard(state, issue) {
    const attachments = Array.isArray(issue.fields?.attachment) ? issue.fields.attachment : [];
    const card = createEl(doc, 'section', 'card');
    const head = createEl(doc, 'div', 'card-header');
    const title = createEl(doc, 'h2', 'card-title');
    title.appendChild(createIcon('paperclip', doc));
    title.appendChild(doc.createTextNode(`附件 (${attachments.length})`));
    head.appendChild(title);
    card.appendChild(head);

    if (attachments.length === 0) {
      card.appendChild(createEl(doc, 'p', 'field-hint', '当前 Issue 没有附件。'));
      return card;
    }

    const list = createEl(doc, 'div', 'attachment-list');
    for (const att of attachments) {
      const item = createEl(doc, 'div', 'attachment-item');
      const main = createEl(doc, 'div', 'attachment-main');

      const info = createEl(doc, 'div', 'attachment-info');
      info.appendChild(createEl(doc, 'span', 'attachment-name', att.filename));

      const meta = createEl(doc, 'div', 'attachment-meta');
      meta.appendChild(createEl(doc, 'span', '', formatBytes(att.size)));
      if (att.mimeType) {
        meta.appendChild(createEl(doc, 'span', '', `· ${att.mimeType}`));
      }
      if (isLargeAttachment(att.size, state.settings.attachmentAutoConfirmMb)) {
        meta.appendChild(
          createEl(
            doc,
            'span',
            'badge badge-prio-high',
            `大文件 > ${state.settings.attachmentAutoConfirmMb} MB`,
          ),
        );
      }
      const cached = state.downloadedByAttachment[`${issue.key}:${att.id}`];
      if (cached) {
        const shaShort = typeof cached.sha256 === 'string' && cached.sha256.length >= 12
          ? ` · SHA-256: ${cached.sha256.slice(0, 12)}…`
          : '';
        const cachedBadge = createEl(
          doc,
          'span',
          'badge badge-status-done',
          `已缓存${shaShort}`,
        );
        if (cached.sha256) {
          cachedBadge.title = `完整 SHA-256: ${cached.sha256}`;
        }
        meta.appendChild(cachedBadge);
      }
      info.appendChild(meta);
      main.appendChild(info);

      const isDownloading = Boolean(state.downloadingIds[att.id]);
      const btns = createEl(doc, 'div', 'attachment-btns');
      btns.appendChild(
        createButton(doc, {
          label: isDownloading ? '下载中…' : cached ? '重新下载' : '下载',
          icon: 'download',
          className: 'btn btn-sm',
          focusKey: `att-dl-${att.id}`,
          disabled: isDownloading,
          onClick: () => {
            void store.downloadAttachment(att.id).catch(() => {});
          },
        }),
      );
      btns.appendChild(
        createButton(doc, {
          label: '另存为',
          icon: 'save',
          className: 'btn btn-sm',
          focusKey: `att-saveas-${att.id}`,
          disabled: isDownloading,
          onClick: () => store.openSaveAsDialog(att.id),
        }),
      );
      main.appendChild(btns);
      item.appendChild(main);

      // Live progress bar driven by `attachment:progress`
      const prog = state.attachmentProgress[att.id];
      if (prog && (prog.state === 'downloading' || isDownloading)) {
        const total = Number(prog.total || att.size || 0);
        const pct = total > 0 ? Math.min(100, Math.round((prog.bytes / total) * 100)) : 35;
        const track = createEl(doc, 'div', 'progress-track');
        const fill = createEl(doc, 'div', 'progress-fill');
        fill.style.width = `${pct}%`;
        track.appendChild(fill);
        item.appendChild(track);
        item.appendChild(
          createEl(
            doc,
            'span',
            'progress-caption',
            `下载进度：${formatBytes(prog.bytes)}${total > 0 ? ` / ${formatBytes(total)} (${pct}%)` : ''}`,
          ),
        );
      } else if (prog?.state === 'failed') {
        item.appendChild(createEl(doc, 'span', 'progress-caption', '上次下载失败，可点击重试。'));
      }

      list.appendChild(item);
    }

    card.appendChild(list);
    return card;
  }

  function renderBotAnalysisCard(state, issue) {
    const card = createEl(doc, 'section', 'card card-bot');
    const head = createEl(doc, 'div', 'card-header');
    const title = createEl(doc, 'h2', 'card-title');
    title.appendChild(createIcon('spark', doc));
    title.appendChild(doc.createTextNode('交给 Orca Bot 分析'));
    head.appendChild(title);
    head.appendChild(
      createButton(doc, {
        label: state.botsLoading ? '刷新中' : '刷新 Bot',
        icon: 'refresh',
        className: 'btn btn-sm',
        focusKey: 'btn-refresh-bots',
        disabled: state.botsLoading,
        onClick: () => void store.loadBots(),
      }),
    );
    card.appendChild(head);
    card.appendChild(
      createEl(
        doc,
        'p',
        'card-subtitle',
        '独立委派本地 Orca Bot 结合描述、评论与日志附件进行深度诊断（不会自动向 Jira 发评论）。',
      ),
    );

    // 1. Bot Selector
    const botField = createEl(doc, 'div', 'field-group');
    const botLabel = createEl(doc, 'label', 'field-label', '选择目标 Orca Bot');
    botLabel.htmlFor = 'bot-select';
    botField.appendChild(botLabel);

    const botSelect = createEl(doc, 'select', 'select');
    botSelect.id = 'bot-select';
    botSelect.dataset.focus = 'bot-select';
    botSelect.disabled = state.botSubmitting || state.botsLoading;

    if (state.bots.length === 0) {
      const opt = doc.createElement('option');
      opt.value = '';
      opt.textContent = state.botsLoading
        ? '正在加载可用 Orca Bot…'
        : '暂无可用 Orca Bot（请先在 Orca 中创建 Bot）';
      botSelect.appendChild(opt);
    } else {
      for (const bot of state.bots) {
        const opt = doc.createElement('option');
        opt.value = bot.name;
        opt.textContent = `${bot.name} — ${extractBotSpecialty(bot)}`;
        botSelect.appendChild(opt);
      }
      botSelect.value = state.selectedBotName || state.bots[0].name;
    }
    botSelect.addEventListener('change', () => {
      store.setSelectedBot(botSelect.value);
    });
    botField.appendChild(botSelect);
    if (state.botsError) {
      botField.appendChild(
        createEl(doc, 'span', 'field-hint', `获取 Bot 列表提示：${state.botsError}`),
      );
    }
    card.appendChild(botField);

    // 2. Analysis Mode Toggle (`question` vs `handoff`)
    const modeField = createEl(doc, 'div', 'field-group');
    modeField.appendChild(createEl(doc, 'span', 'field-label', '分析模式'));
    const modeGrid = createEl(doc, 'div', 'mode-toggle');
    for (const [mKey, mTitle, mDesc] of [
      ['question', '快速问答 (question)', '聚焦分析并返回结构化诊断结论'],
      ['handoff', '深度接管 (handoff)', '交由 Bot 在独立对话中持续深入排查'],
    ]) {
      const btn = createEl(
        doc,
        'button',
        `mode-option ${state.botMode === mKey ? 'is-selected' : ''}`.trim(),
      );
      btn.type = 'button';
      btn.dataset.focus = `bot-mode-${mKey}`;
      btn.disabled = state.botSubmitting;
      btn.setAttribute('aria-pressed', String(state.botMode === mKey));
      btn.appendChild(createEl(doc, 'strong', '', mTitle));
      btn.appendChild(createEl(doc, 'small', '', mDesc));
      btn.addEventListener('click', () => store.setBotMode(mKey));
      modeGrid.appendChild(btn);
    }
    modeField.appendChild(modeGrid);
    card.appendChild(modeField);

    // 3. Attachment Checkboxes (auto-selected .log / .txt / .zip etc.)
    const attachments = Array.isArray(issue.fields?.attachment) ? issue.fields.attachment : [];
    const attField = createEl(doc, 'div', 'field-group');
    const attHead = createEl(doc, 'div', 'field-label-row');
    attHead.appendChild(
      createEl(
        doc,
        'span',
        'field-label',
        `附带分析附件（已选 ${state.selectedAttachmentIds.length}/${attachments.length}，默认勾选日志类）`,
      ),
    );
    if (attachments.length > 0) {
      const toggleBtns = createEl(doc, 'div', 'chip-row');
      toggleBtns.appendChild(
        createButton(doc, {
          label: '全选',
          className: 'btn btn-sm',
          disabled: state.botSubmitting,
          onClick: () => store.selectAllBotAttachments(),
        }),
      );
      toggleBtns.appendChild(
        createButton(doc, {
          label: '取消全选',
          className: 'btn btn-sm',
          disabled: state.botSubmitting,
          onClick: () => store.clearAllBotAttachments(),
        }),
      );
      attHead.appendChild(toggleBtns);
    }
    attField.appendChild(attHead);

    if (attachments.length === 0) {
      attField.appendChild(createEl(doc, 'span', 'field-hint', '无附件，将仅发送 Issue 描述与评论上下文。'));
    } else {
      const checklist = createEl(doc, 'div', 'bot-att-checklist');
      for (const att of attachments) {
        const row = createEl(doc, 'label', 'bot-att-row');
        const cb = doc.createElement('input');
        cb.type = 'checkbox';
        cb.checked = state.selectedAttachmentIds.includes(att.id);
        cb.disabled = state.botSubmitting;
        cb.dataset.focus = `bot-att-${att.id}`;
        cb.addEventListener('change', () => store.toggleBotAttachment(att.id));
        row.appendChild(cb);
        row.appendChild(createEl(doc, 'span', '', `${att.filename} (${formatBytes(att.size)})`));
        if (isLargeAttachment(att.size, state.settings.attachmentAutoConfirmMb)) {
          row.appendChild(createEl(doc, 'span', 'badge badge-prio-high', '大文件 · 需确认'));
        }
        checklist.appendChild(row);
      }
      attField.appendChild(checklist);
    }
    card.appendChild(attField);

    // 4. Optional Extra Instruction
    const instField = createEl(doc, 'div', 'field-group');
    const instLabel = createEl(doc, 'label', 'field-label', '补充排查指令（可选）');
    instLabel.htmlFor = 'bot-instruction';
    instField.appendChild(instLabel);

    const instArea = createEl(doc, 'textarea', 'textarea');
    instArea.id = 'bot-instruction';
    instArea.dataset.focus = 'bot-instruction';
    instArea.rows = 2;
    instArea.value = state.botInstruction;
    instArea.disabled = state.botSubmitting;
    instArea.placeholder = '例如：请重点排查充电/音频/内核 panic 原因…';
    instArea.addEventListener('input', () => {
      store.setBotInstruction(instArea.value, { silent: true });
    });
    instField.appendChild(instArea);

    const promptChips = createEl(doc, 'div', 'prompt-chips');
    for (const suggestion of BOT_PROMPT_SUGGESTIONS) {
      promptChips.appendChild(
        createButton(doc, {
          label: suggestion.slice(0, 14) + '…',
          title: suggestion,
          className: 'chip',
          disabled: state.botSubmitting,
          onClick: () => store.setBotInstruction(suggestion),
        }),
      );
    }
    instField.appendChild(promptChips);
    card.appendChild(instField);

    // 5. Submit Button
    card.appendChild(
      createButton(doc, {
        label: state.botSubmitting
          ? (state.botStatusHint || '正在发送给 Bot 分析…')
          : '发送给 Bot 分析',
        icon: 'send',
        className: 'btn btn-bot',
        focusKey: 'btn-submit-bot-analysis',
        disabled: state.botSubmitting || !state.selectedBotName,
        onClick: () => void store.submitBotAnalysis(),
      }),
    );

    // 6. Active & Historical Bot Job Status / Inline Result Card
    if (state.botJobs.length > 0) {
      const activeJob =
        state.botJobs.find((j) => j.id === state.activeJobId) || state.botJobs[0];

      const jobCard = createEl(doc, 'div', 'job-card');
      const jobHeader = createEl(doc, 'div', 'job-header');

      if (state.botJobs.length > 1) {
        const jobSwitcher = createEl(doc, 'select', 'select');
        jobSwitcher.style.width = 'auto';
        jobSwitcher.style.maxWidth = '220px';
        jobSwitcher.dataset.focus = 'bot-job-switcher';
        for (const jb of state.botJobs) {
          const opt = doc.createElement('option');
          opt.value = jb.id;
          opt.textContent = `${jb.botName} · ${formatDateTime(jb.createdAt).slice(5)}`;
          jobSwitcher.appendChild(opt);
        }
        jobSwitcher.value = activeJob.id;
        jobSwitcher.addEventListener('change', () => store.selectActiveJob(jobSwitcher.value));
        jobHeader.appendChild(jobSwitcher);
      } else {
        jobHeader.appendChild(
          createEl(doc, 'strong', 'field-label', `Bot 任务 · ${activeJob.botName}`),
        );
      }

      const stMeta = formatJobStateMeta(activeJob.state);
      const pillWrap = createEl(doc, 'div', 'chip-row');
      const stPill = createEl(doc, 'span', `status-pill ${stMeta.cls}`);
      stPill.appendChild(createEl(doc, 'span', 'status-dot'));
      stPill.appendChild(doc.createTextNode(stMeta.label));
      pillWrap.appendChild(stPill);
      pillWrap.appendChild(
        createButton(doc, {
          icon: 'refresh',
          className: 'btn-icon',
          title: '刷新任务状态',
          onClick: () => void store.refreshBotJob(activeJob.id),
        }),
      );
      jobHeader.appendChild(pillWrap);
      jobCard.appendChild(jobHeader);

      if (activeJob.state === 'running' || activeJob.state === 'sending') {
        jobCard.appendChild(
          createEl(
            doc,
            'p',
            'field-hint',
            `任务已投递至 ${activeJob.botName}，正在等待分析回复（收到 bot:jobUpdated 事件后将自动展示结果）…`,
          ),
        );
      }

      if (activeJob.error) {
        jobCard.appendChild(createEl(doc, 'div', 'error-banner', activeJob.error));
      }

      if (activeJob.result) {
        const resBox = createEl(doc, 'div', 'job-result-box');
        resBox.appendChild(
          renderRichTextNodes(activeJob.result, {
            document: doc,
            onOpenUrl: (url) => void bridge.openExternal(url),
          }),
        );
        jobCard.appendChild(resBox);
      }

      const jobActions = createEl(doc, 'div', 'job-actions');
      if (activeJob.result) {
        jobActions.appendChild(
          createButton(doc, {
            label: '复制结果',
            icon: 'copy',
            className: 'btn btn-sm',
            focusKey: 'btn-copy-bot-result',
            onClick: async () => {
              const ok = await copyTextToClipboard(activeJob.result, doc);
              if (ok) {
                store.state.toast = { kind: 'success', message: '分析结果已复制到剪贴板' };
              } else {
                store.state.toast = { kind: 'error', message: '剪贴板不可用，请手动选中复制' };
              }
              render();
            },
          }),
        );
        jobActions.appendChild(
          createButton(doc, {
            label: '填入 Comment 输入框',
            icon: 'comment',
            className: 'btn btn-sm',
            focusKey: 'btn-fill-comment-from-bot',
            onClick: () => store.fillCommentFromJob(activeJob.id),
          }),
        );
      }
      jobActions.appendChild(
        createButton(doc, {
          label: '在 Bot 对话中打开',
          icon: 'bot',
          className: 'btn btn-sm',
          focusKey: 'btn-open-bot-chat',
          disabled: !activeJob.chatId,
          title: activeJob.chatId ? '在 Orca 中聚焦打开该 Bot 对话' : '当前任务尚无关联会话 ID',
          onClick: () => void store.openBotChat(activeJob.id),
        }),
      );
      jobCard.appendChild(jobActions);
      card.appendChild(jobCard);
    }

    return card;
  }

  function renderCommentsCard(state, issue) {
    const comments = Array.isArray(issue.fields?.comment?.comments)
      ? issue.fields.comment.comments
      : [];
    const card = createEl(doc, 'section', 'card');
    const head = createEl(doc, 'div', 'card-header');
    const title = createEl(doc, 'h2', 'card-title');
    title.appendChild(createIcon('comment', doc));
    title.appendChild(doc.createTextNode(`评论 (${comments.length})`));
    head.appendChild(title);
    card.appendChild(head);

    if (comments.length === 0) {
      card.appendChild(createEl(doc, 'p', 'field-hint', '暂无评论。'));
    } else {
      const list = createEl(doc, 'div', 'comment-list');
      for (const c of comments) {
        const item = createEl(doc, 'article', 'comment-item');
        const cHead = createEl(doc, 'div', 'comment-head');
        cHead.appendChild(
          createEl(doc, 'span', 'comment-author', c.author?.displayName || c.author?.name || '匿名用户'),
        );
        if (c.created) {
          cHead.appendChild(createEl(doc, 'time', 'comment-time', formatDateTime(c.created)));
        }
        item.appendChild(cHead);
        item.appendChild(
          renderRichTextNodes(c.body, {
            document: doc,
            emptyText: '（空评论）',
            onOpenUrl: (url) => void bridge.openExternal(url),
          }),
        );
        list.appendChild(item);
      }
      card.appendChild(list);
    }

    // Ordinary Comment Composer (no @orca-bots coupling)
    const composer = createEl(doc, 'div', 'comment-composer');
    const label = createEl(doc, 'label', 'field-label', '添加 Jira 评论');
    label.htmlFor = 'comment-input';
    composer.appendChild(label);

    const textarea = createEl(doc, 'textarea', 'textarea');
    textarea.id = 'comment-input';
    textarea.dataset.focus = 'comment-input';
    textarea.rows = 3;
    textarea.value = state.commentDraft;
    textarea.disabled = state.commentSubmitting;
    textarea.placeholder = '输入要发布到 Jira 的普通评论内容（Ctrl/Cmd + Enter 快捷发布）…';
    const submitCommentBtn = createButton(doc, {
      label: state.commentSubmitting ? '发布中…' : '发布评论',
      icon: 'send',
      className: 'btn btn-primary',
      focusKey: 'btn-submit-comment',
      disabled: state.commentSubmitting || !state.commentDraft.trim(),
      onClick: () => void store.submitComment(),
    });

    textarea.addEventListener('input', () => {
      store.setCommentDraft(textarea.value, { silent: true });
      submitCommentBtn.disabled = store.state.commentSubmitting || !textarea.value.trim();
    });
    textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void store.submitComment();
      }
    });
    composer.appendChild(textarea);

    const foot = createEl(doc, 'div', 'composer-foot');
    foot.appendChild(
      createEl(doc, 'span', 'field-hint', '提示：评论将直接发送到 Jira 服务器，请确认内容无误。'),
    );
    foot.appendChild(submitCommentBtn);
    composer.appendChild(foot);
    card.appendChild(composer);
    return card;
  }

  function renderIssueDetailView(state) {
    const shell = createEl(doc, 'div', 'detail-shell');

    // Navigation bar
    const nav = createEl(doc, 'div', 'detail-nav');
    if (mode === 'panel') {
      nav.appendChild(
        createButton(doc, {
          label: '返回列表',
          icon: 'back',
          className: 'btn btn-sm',
          focusKey: 'btn-back-list',
          onClick: () => store.backToList(),
        }),
      );
    } else {
      nav.appendChild(
        createEl(
          doc,
          'span',
          'badge badge-status-progress',
          state.editorContext?.issueKey
            ? `.xiaomi-jira 双栏大屏视图 · ${state.editorContext.issueKey}`
            : '.xiaomi-jira 双栏大屏视图',
        ),
      );
    }

    if (state.activeIssueKey) {
      nav.appendChild(
        createButton(doc, {
          label: state.detailLoading ? '刷新中…' : '刷新详情',
          icon: 'refresh',
          className: 'btn btn-sm',
          focusKey: 'btn-refresh-detail',
          disabled: state.detailLoading,
          onClick: () => void store.openIssue(state.activeIssueKey),
        }),
      );
    }
    shell.appendChild(nav);

    if (state.detailError) {
      const err = createEl(doc, 'div', 'error-banner');
      err.setAttribute('role', 'alert');
      err.appendChild(createEl(doc, 'div', '', state.detailError));
      const actions = createEl(doc, 'div', 'chip-row');
      if (state.activeIssueKey) {
        actions.appendChild(
          createButton(doc, {
            label: '重试加载',
            icon: 'refresh',
            className: 'btn btn-sm',
            onClick: () => void store.openIssue(state.activeIssueKey),
          }),
        );
      } else if (mode === 'editor') {
        actions.appendChild(
          createButton(doc, {
            label: '重新解析文档',
            icon: 'refresh',
            className: 'btn btn-sm',
            onClick: () => void store.loadEditorDocument(),
          }),
        );
      }
      actions.appendChild(
        createButton(doc, {
          label: '连接与凭证设置',
          icon: 'key',
          className: 'btn btn-sm',
          onClick: () => store.setDrawerOpen(true),
        }),
      );
      err.appendChild(actions);
      shell.appendChild(err);
    }

    if (state.detailLoading && !state.issue) {
      const loading = createEl(doc, 'div', 'empty-state');
      loading.appendChild(
        createEl(doc, 'h3', '', `正在加载 ${state.activeIssueKey || 'Issue'} 详情…`),
      );
      loading.appendChild(createEl(doc, 'p', '', '正在同步描述、附件、评论与本地 Orca Bot 任务记录…'));
      shell.appendChild(loading);
      return shell;
    }

    if (!state.issue) {
      if (!state.detailError) {
        const empty = createEl(doc, 'div', 'empty-state');
        empty.appendChild(createEl(doc, 'h3', '', '未选择 Jira Issue'));
        shell.appendChild(empty);
      }
      return shell;
    }

    const issue = state.issue;

    // Issue Header Card
    const headerCard = createEl(doc, 'section', 'detail-header-card');
    const topRow = createEl(doc, 'div', 'detail-header-top');
    topRow.appendChild(renderIssueBadges(issue));

    const headerActions = createEl(doc, 'div', 'detail-actions');
    headerActions.appendChild(
      createButton(doc, {
        label: '在浏览器打开',
        icon: 'external',
        className: 'btn btn-sm',
        focusKey: 'btn-open-external',
        onClick: () => void store.openIssueInBrowser(),
      }),
    );
    if (mode === 'panel') {
      headerActions.appendChild(
        createButton(doc, {
          label: '在 Editor 标签页大屏打开',
          icon: 'expand',
          className: 'btn btn-sm btn-primary',
          focusKey: 'btn-open-editor-tab',
          onClick: () => void store.openInEditorTab(),
        }),
      );
    }
    topRow.appendChild(headerActions);
    headerCard.appendChild(topRow);
    headerCard.appendChild(
      createEl(doc, 'h1', 'detail-title', issue.fields?.summary || '（无标题）'),
    );
    shell.appendChild(headerCard);

    // Responsive Layout:
    // - Editor mode (`editor/index.html`): 2-column grid (Left: Description + Comments; Right: Metadata + Attachments + Orca Bot Analysis)
    // - Panel mode (`panel/index.html`): single-column stack (Metadata -> Description -> Attachments -> Orca Bot Analysis -> Comments)
    const grid = createEl(doc, 'div', 'detail-grid');
    if (mode === 'editor') {
      const leftCol = createEl(doc, 'div', 'detail-col-main');
      leftCol.appendChild(renderDescriptionCard(issue));
      leftCol.appendChild(renderCommentsCard(state, issue));

      const rightCol = createEl(doc, 'div', 'detail-col-side');
      rightCol.appendChild(renderMetadataCard(issue));
      rightCol.appendChild(renderAttachmentsCard(state, issue));
      rightCol.appendChild(renderBotAnalysisCard(state, issue));

      grid.appendChild(leftCol);
      grid.appendChild(rightCol);
    } else {
      grid.appendChild(renderMetadataCard(issue));
      grid.appendChild(renderDescriptionCard(issue));
      grid.appendChild(renderAttachmentsCard(state, issue));
      grid.appendChild(renderBotAnalysisCard(state, issue));
      grid.appendChild(renderCommentsCard(state, issue));
    }

    shell.appendChild(grid);
    return shell;
  }

  function renderConfirmModal(state) {
    if (!state.confirmDialog) return null;
    const { attachment } = state.confirmDialog;
    const backdrop = createEl(doc, 'div', 'modal-backdrop');
    const card = createEl(doc, 'div', 'modal-card');
    card.setAttribute('role', 'alertdialog');
    card.setAttribute('aria-label', '确认下载大附件');

    card.appendChild(createEl(doc, 'h3', 'modal-title', '确认下载大体积附件'));
    card.appendChild(
      createEl(
        doc,
        'p',
        'field-hint',
        `附件「${attachment.filename}」大小为 ${formatBytes(attachment.size)}，超过自动确认阈值（${state.settings.attachmentAutoConfirmMb} MB）。确认继续下载到本地安全缓存吗？`,
      ),
    );

    const actions = createEl(doc, 'div', 'modal-actions');
    actions.appendChild(
      createButton(doc, {
        label: '取消',
        className: 'btn',
        onClick: () => store.cancelConfirmDialog(),
      }),
    );
    actions.appendChild(
      createButton(doc, {
        label: '确认下载',
        icon: 'download',
        className: 'btn btn-primary',
        focusKey: 'btn-confirm-large-dl',
        onClick: () => void store.confirmLargeAttachmentDownload(),
      }),
    );
    card.appendChild(actions);
    backdrop.appendChild(card);
    return backdrop;
  }

  function renderSaveAsModal(state) {
    if (!state.saveAsDialog) return null;
    const dlg = state.saveAsDialog;
    const backdrop = createEl(doc, 'div', 'modal-backdrop');
    const card = createEl(doc, 'form', 'modal-card');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', '附件另存为');

    card.appendChild(createEl(doc, 'h3', 'modal-title', `另存为：${dlg.attachment.filename}`));
    const field = createEl(doc, 'div', 'field-group');
    const label = createEl(doc, 'label', 'field-label', '目标绝对路径（目标文件不可已存在）');
    label.htmlFor = 'save-as-dest';
    field.appendChild(label);

    const input = createEl(doc, 'input', 'input jql-input');
    input.id = 'save-as-dest';
    input.dataset.focus = 'save-as-dest';
    input.type = 'text';
    input.value = dlg.destination;
    input.disabled = dlg.saving;
    input.addEventListener('input', () => {
      store.updateSaveAsDestination(input.value, { silent: true });
    });
    field.appendChild(input);
    if (dlg.error) {
      field.appendChild(createEl(doc, 'span', 'error-banner', dlg.error));
    }
    card.appendChild(field);

    card.addEventListener('submit', (e) => {
      e.preventDefault();
      void store.confirmSaveAs();
    });

    const actions = createEl(doc, 'div', 'modal-actions');
    actions.appendChild(
      createButton(doc, {
        label: '取消',
        className: 'btn',
        disabled: dlg.saving,
        onClick: () => store.closeSaveAsDialog(),
      }),
    );
    actions.appendChild(
      createButton(doc, {
        label: dlg.saving ? '保存中…' : '确认保存',
        icon: 'save',
        className: 'btn btn-primary',
        focusKey: 'btn-confirm-saveas',
        disabled: dlg.saving,
        onClick: () => void store.confirmSaveAs(),
      }),
    );
    card.appendChild(actions);
    backdrop.appendChild(card);
    return backdrop;
  }

  function render() {
    if (isComposing) {
      pendingRender = true;
      return;
    }
    const ctx = captureViewContext();
    const state = store.state;

    root.replaceChildren();
    root.appendChild(renderTopBar(state));

    const toastEl = renderToast(state);
    if (toastEl) root.appendChild(toastEl);

    const scroll = createEl(doc, 'main', 'workspace-scroll');
    if (mode === 'editor' || state.view === 'detail') {
      scroll.appendChild(renderIssueDetailView(state));
    } else {
      scroll.appendChild(renderIssueListView(state));
    }
    root.appendChild(scroll);

    const drawerEl = renderAuthDrawer(state);
    if (drawerEl) root.appendChild(drawerEl);

    const confirmModal = renderConfirmModal(state);
    if (confirmModal) root.appendChild(confirmModal);

    const saveAsModal = renderSaveAsModal(state);
    if (saveAsModal) root.appendChild(saveAsModal);

    restoreViewContext(ctx);
  }

  // Global keyboard shortcuts (Escape to dismiss modals/drawer/back to list)
  const onKeyDown = (e) => {
    if (e.key !== 'Escape') return;
    if (store.state.confirmDialog) {
      e.preventDefault();
      store.cancelConfirmDialog();
    } else if (store.state.saveAsDialog) {
      e.preventDefault();
      store.closeSaveAsDialog();
    } else if (store.state.drawerOpen) {
      e.preventDefault();
      wipeSecretDraft();
      store.setDrawerOpen(false);
    } else if (mode === 'panel' && store.state.view === 'detail') {
      e.preventDefault();
      store.backToList();
    }
  };
  const onCompositionStart = () => {
    isComposing = true;
  };
  const onCompositionEnd = () => {
    isComposing = false;
    if (pendingRender) {
      pendingRender = false;
      render();
    }
  };
  root.addEventListener('compositionstart', onCompositionStart);
  root.addEventListener('compositionend', onCompositionEnd);
  doc.addEventListener('keydown', onKeyDown);

  const unsubscribe = store.subscribe(() => render());
  render();
  const ready = store.bootstrap();

  return {
    store,
    ready,
    render,
    dispose() {
      root.removeEventListener('compositionstart', onCompositionStart);
      root.removeEventListener('compositionend', onCompositionEnd);
      doc.removeEventListener('keydown', onKeyDown);
      unsubscribe();
      store.dispose();
    },
  };
}
