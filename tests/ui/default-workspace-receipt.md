# 回执：默认大屏工作区与列表点击直开 Editor

- 结果：完成前端实现及回归测试，未执行 git commit。
- 本次修改：`src/ui/app-view.js`、`src/ui/store.js`、`src/ui/styles.css`、`tests/ui/rpc.test.mjs`、`tests/ui/dom-and-offline.test.mjs`；新增 `tests/ui/editor-preferences.test.mjs` 和本回执。
- 接入已有的 `src/ui/rpc.js` workspace 三个 RPC 及 `openInEditorTab` 可选 workspaceTarget 支持，补全契约测试；接入已有的 `src/ui/format.js` 默认偏好（跟随当前工作区，点击直开默认启用）。这两个文件在本次工作开始前已有改动，本次未再次修改。

## 行为

1. 连接抽屉新增「大屏 Editor 偏好设置」，支持跟随当前工作区、动态工作区 ID 选择及自定义本地绝对目录；保存调用 `workspace.setEditorPreferences`。
2. 启动时读取偏好和工作区，打开抽屉时重新读取；草稿与已保存偏好隔离，读取失败单独提示，保存失败保留已保存值。
3. Panel 打开列表 Issue 详情时，并行发起 `jira.openInEditorTab({ issueKey })`，由 Worker 根据已保存默认工作区/当前激活工作区决定目标。关闭开关或处于 Editor 模式时不自动打开；详情刷新不重复打开。
4. 自动打开失败静默降级，不影响详情；详情页手动打开失败仍提示错误。自动与手动请求均捕获 issueKey，旧详情的手动请求完成后不会向新详情发出成功/失败提示。

## 验证

- `node --test tests/ui/*.test.mjs`：23 项通过，0 失败。
- `git diff --check -- src/ui tests/ui`：通过。
- 新增测试覆盖 RPC 工作区调用与可选目标、三种工作区保存、路径校验、读写失败、未保存草稿、DOM 下拉/路径/开关交互与重新打开回显、并行自动打开、静默降级、手动错误提示、禁用开关、Editor 模式和快速切单竞态。
- 本次仅在授权目录内修改文件，保留工作区启动时已有的其他任务改动；未运行真实 Orca/Jira 联调。

## 剩余

前端任务无未完成项；真实 Orca 工作区创建与 Editor Tab 打开需集成环境验收。
