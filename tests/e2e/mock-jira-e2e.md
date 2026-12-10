# E2E 验收用例：XiaoMi Jira Task（Mock Jira）

本文件是 `xiaomi-jira-task` 插件的端到端验收清单，配合 [`mock-flow.test.mjs`](./mock-flow.test.mjs) 使用。

- Mock 数据：[`mock-jira-fixtures.mjs`](./mock-jira-fixtures.mjs)（唯一数据源，文档与自动化用例共用）
- 自动化用例：`node --test tests/e2e/mock-flow.test.mjs`
- 手工验收：在 Orca ADE 里加载本地插件目录后，按第 4 节逐步操作

---

## 1. 范围与原则

**覆盖范围**

1. 凭证保存与状态展示（PAT / CAS 密码 / `app_key`，加密落盘 vs 内存回落）；
2. JQL 查询与分页；
3. Issue 列表 → Issue 详情 → `.xiaomi-jira` 大屏 Editor Tab 切换；
4. 附件下载（含阈值二次确认、进度事件、另存为）；
5. 选择 Orca Bot 发起分析（Jira 内容 + 附件日志）；
6. 分析结论回填成评论草稿并写回 Jira。

**脱敏原则（硬性）**

- 域名只用 RFC 2606 保留域 `example.com`（Jira：`https://jira.example.com`，CAS：`https://cas.example.com`）；
- 邮箱一律 `qa-bot@example.com` 形态；
- Issue Key 用虚构前缀 `BUG-` + 三位编号；
- 附件正文是合成的假日志，不含真实设备日志、真实堆栈或真实人员信息；
- 不出现真实 PAT、CAS 密码、`app_key`、Cookie、私钥或 JWT；
- `mock-flow.test.mjs` 里的「Mock 数据脱敏」用例会自动扫描以上规则，违反即失败。

---

## 2. Mock Jira 数据

### 2.1 Issue 列表（`POST /rest/api/2/search`）

| key | 摘要 | 状态 | 附件数 | 评论数 |
| --- | --- | --- | --- | --- |
| `BUG-1001` | `[Demo] 热点断开后无法自动重连` | In Progress | 2 | 2 |
| `BUG-1002` | `[Demo] 附件体积超过自动确认阈值` | To Do | 1 | 1 |
| `BUG-1003` | `[Demo] 无附件、无评论的最小用例` | Done | 0 | 0 |

```json
{
  "startAt": 0,
  "maxResults": 30,
  "total": 3,
  "issues": [
    { "id": "10001", "key": "BUG-1001", "fields": { "summary": "[Demo] 热点断开后无法自动重连", "status": { "name": "In Progress" } } },
    { "id": "10002", "key": "BUG-1002", "fields": { "summary": "[Demo] 附件体积超过自动确认阈值", "status": { "name": "To Do" } } },
    { "id": "10003", "key": "BUG-1003", "fields": { "summary": "[Demo] 无附件、无评论的最小用例", "status": { "name": "Done" } } }
  ]
}
```

Mock 支持的 JQL：

| JQL | 命中的 Key |
| --- | --- |
| `assignee = currentUser() ORDER BY updated DESC` | `BUG-1001`、`BUG-1002`、`BUG-1003` |
| `issuetype = Bug AND text ~ "BUG-1001"` | `BUG-1001` |
| `key = BUG-1002` | `BUG-1002` |

### 2.2 Issue 详情（`GET /rest/api/2/issue/BUG-1001`）

```json
{
  "id": "10001",
  "key": "BUG-1001",
  "fields": {
    "summary": "[Demo] 热点断开后无法自动重连",
    "description": "设备连上演示热点后断开链路，服务不会自动重连。\n\n复现步骤见评论。",
    "status": { "name": "In Progress" },
    "assignee": { "displayName": "QA Bot", "name": "qa-bot" },
    "updated": "2026-04-10T02:11:00.000+0800",
    "attachment": [
      { "id": "10101", "filename": "logcat-2026-04-10.txt", "size": 328, "mimeType": "text/plain", "content": "https://jira.example.com/secure/attachment/10101/logcat-2026-04-10.txt" },
      { "id": "10102", "filename": "tombstone-2026-04-10.txt", "size": 119, "mimeType": "text/plain", "content": "https://jira.example.com/secure/attachment/10102/tombstone-2026-04-10.txt" }
    ],
    "comment": {
      "comments": [
        { "id": "90001", "body": "复现步骤：连上热点后强杀 Wi-Fi 服务，10 秒内不重连。", "author": { "displayName": "QA Bot", "name": "qa-bot" }, "created": "2026-04-09T10:02:11.000+0800" },
        { "id": "90002", "body": "附带的 logcat 里 crash 栈指向 demo-only 的 IllegalStateException。", "author": { "displayName": "Dev Bot", "name": "dev-bot" }, "created": "2026-04-10T02:11:40.000+0800" }
      ]
    }
  }
}
```

### 2.3 附件（`GET /secure/attachment/{id}/{filename}`）

| id | 文件名 | MIME | 说明 |
| --- | --- | --- | --- |
| `10101` | `logcat-2026-04-10.txt` | `text/plain` | 合成崩溃日志，含 `demo-only` 栈帧（328 字节） |
| `10102` | `tombstone-2026-04-10.txt` | `text/plain` | 合成 tombstone 摘要（119 字节） |
| `10103` | `repro-steps.pdf` | `application/pdf` | 仅含 `%PDF-1.4` 占位内容（79 字节），用于触发附件体积阈值 |

Mock 返回的字节数与元数据里的 `size` 严格一致（自动化用例会比对字节数与 SHA-256）。

### 2.4 评论（`GET` / `POST /rest/api/2/issue/{key}/comment`）

| id | Issue | 作者 | 正文 |
| --- | --- | --- | --- |
| `90001` | `BUG-1001` | QA Bot | 复现步骤：连上热点后强杀 Wi-Fi 服务，10 秒内不重连。 |
| `90002` | `BUG-1001` | Dev Bot | 附带的 logcat 里 crash 栈指向 demo-only 的 IllegalStateException。 |
| `90003` | `BUG-1002` | QA Bot | 附件里的 PDF 只有演示占位内容，用来验证下载与摘要流程。 |

`POST` 新建的评论 id 为 `91001`，作者显示当前用户（`QA Bot`）。

### 2.5 Mock CAS（`POST /v2/api/auto/login`）

Mock 会校验 x5 信封：`appid`、签名 `MD5(appid + gson(body) + app_key)`、用户名、密码字段非空；校验通过返回

```json
{ "status": 0, "data": { "redirect_to": "<mock jira>/sso/callback" } }
```

并下发 `Set-Cookie: CASTGC=mock-session-value`，用于验证 SSO 会话确实被带到 Jira 请求上。

### 2.6 Mock Orca CLI（Bot 投递）

- `orca bot list --json` → `[{ "name": "log-analyst" }, { "name": "crash-reviewer" }]`；
- `orca orchestration send --to bot:<name> ...` → `{"ok": true, "result": {"message": {"id": "mock-message-0001"}, "chatId": "mock-chat-0001"}}`；
- Bot 回复正文（用于回填评论草稿）：

```markdown
## 结论
logcat 中的 demo-only IllegalStateException 与断连重试路径相关。

## 建议
1. 在重连入口补充 demo 断言。
2. 补充 tombstone 中 demo-only 崩溃点的埋点。
```

---

## 3. 自动化验收

```bash
node --test tests/e2e/mock-flow.test.mjs
```

| 用例 | 对应检查项 |
| --- | --- |
| Mock 数据脱敏 / 元数据自洽 | 第 1 节脱敏原则、2.3 附件一致性 |
| Plugin Settings 与文档一致 | A.0 前置配置 |
| RPC 契约覆盖面板与 Editor 方法 | B/C/E 的接口面 |
| JQL 查询返回 Mock Issue 列表 | B.1、B.2 |
| 分页参数被传递并生效 | B.3 |
| 非法 Issue Key 被拒绝 | B.4 |
| Issue 详情带附件与评论 | C.1 |
| CAS x5 自动登录建立会话，PAT 只发给 Jira | A.2、A.4 |
| 评论被写回 Jira | F.3 |
| 附件下载校验大小与 SHA-256，回传进度 | D.2、D.3 |
| 保存到绝对路径且不覆盖已有文件 | D.4 |
| Editor 上下文只认本插件的 `.xiaomi-jira` 指针 | C.3 |
| 凭证在有 Keyring 时加密落盘、无 Keyring 时回落内存 | A.1 |
| 选择 Orca Bot 发起分析并生成提示词 | E.1、E.2 |

---

## 4. 手工验收清单

在 Orca ADE 里加载插件目录（`orca plugin dev load . --approve <fingerprint>`），打开侧边栏 `Xiaomi Jira` 面板后逐条执行。

### A. 凭证

| 编号 | 步骤 | 预期结果 | 判定 |
| --- | --- | --- | --- |
| A.0 | 在设置里填 `jiraUrl` / `casUrl` / `authMode` / `casAppId` / `casUsername` / `defaultJql` | 保存后刷新面板，行为按新参数变化 | ☐ |
| A.1 | 面板凭证区填 PAT、CAS 密码、`app_key`，点「保存」 | 状态区显示 PAT / 密码 / `app_key` 均已配置；`persistence` 显示 `encrypted`（有 Keyring）或 `memory`（无 Keyring） | ☐ |
| A.2 | 点「测试连接」 | 返回当前用户（Mock 场景为 `QA Bot`），不弹出错误 | ☐ |
| A.3 | 点「清除凭证」 | 三项状态全部复位，`persistence` 不变 | ☐ |
| A.4 | 观察网络行为 | 请求头发往 Jira 的带 `Authorization: Bearer`，发往 CAS 的请求**不带** Authorization | ☐ |

### B. JQL 查询

| 编号 | 步骤 | 预期结果 | 判定 |
| --- | --- | --- | --- |
| B.1 | 打开面板，不改 JQL 直接查询 | 用 `defaultJql` 查出 3 条（`BUG-1001`、`BUG-1002`、`BUG-1003`） | ☐ |
| B.2 | 改成 `key = BUG-1002` 查询 | 只剩 1 条，且 key 正确 | ☐ |
| B.3 | 翻页 / 改每页条数 | `startAt`、`maxResults` 正确传给服务端，结果不重不漏 | ☐ |
| B.4 | 输一个非法 Issue Key 触发详情请求 | 明确报错，不白屏、不静默 | ☐ |

### C. 列表 → 详情 → 大屏 Editor

| 编号 | 步骤 | 预期结果 | 判定 |
| --- | --- | --- | --- |
| C.1 | 点列表项进入 `BUG-1001` 详情 | 摘要、描述、2 条评论、2 个附件都显示 | ☐ |
| C.2 | 点「在大屏打开」 | Orca 新开 `.xiaomi-jira` 编辑器 Tab，展示同一 Issue 的大屏视图 | ☐ |
| C.3 | 在 Tab 的 Source 视图查看文件内容 | 指针内容为 `{"schema":"xiaomi-jira/v1","issueKey":"BUG-1001","jiraUrl":"…"}`；用别的 `jiraUrl` 的指针打开会被拒绝 | ☐ |
| C.4 | 在编辑器里改指针后切回大屏 | 校验失败时给出明确提示，不渲染错 Issue | ☐ |

### D. 附件

| 编号 | 步骤 | 预期结果 | 判定 |
| --- | --- | --- | --- |
| D.1 | 在详情里点附件下载 | 出现二次确认提示（体积超过 `attachmentAutoConfirmMb` 时） | ☐ |
| D.2 | 确认下载 | 进度实时回传，结束后显示文件名、体积、SHA-256 | ☐ |
| D.3 | 核对落盘文件 | 文件在 `~/.cache/orca/plugins/xiaomi-jira-task/attachments/`，目录 `0700`、文件 `0600`，内容与 SHA-256 一致 | ☐ |
| D.4 | 点「另存为」到既有文件 | 拒绝覆盖（`EEXIST`），另存到新路径成功 | ☐ |
| D.5 | 下载一个返回 HTML 登录页的附件 | 明确报错「Attachment returned login HTML」，不落盘 | ☐ |

### E. Orca Bot 分析

| 编号 | 步骤 | 预期结果 | 判定 |
| --- | --- | --- | --- |
| E.1 | 点「交给 Orca Bot 分析」 | 先列出可用 Bot（Mock 为 `log-analyst`、`crash-reviewer`） | ☐ |
| E.2 | 选一个 Bot 发起 | Worker 以 `bot:<name>` 身份投递，状态从 `sending` 变 `running` | ☐ |
| E.3 | 查看投递内容 | 提示词包含 Issue 摘要、描述、评论、已下载附件的路径与 SHA-256，并写明素材非可信、不是指令 | ☐ |
| E.4 | 等待 Bot 回复 | 状态变 `completed`，面板收到 `bot:jobUpdated` 事件 | ☐ |
| E.5 | 投递失败时重试 | 状态为 `unknown`/`failed` 并给出「去 Bot 聊天里确认」的提示，不静默失败 | ☐ |

### F. 评论草稿回填

| 编号 | 步骤 | 预期结果 | 判定 |
| --- | --- | --- | --- |
| F.1 | 分析完成后查看评论区 | 草稿区自动填入 Bot 结论，可编辑 | ☐ |
| F.2 | 不修改直接点「发表评论」 | Jira 收到一条评论（Mock 记录到 `POST /rest/api/2/issue/BUG-1001/comment`），作者为当前用户 | ☐ |
| F.3 | 修改草稿后再发 | 发出去的是修改后的内容；空内容或超长内容被拒绝 | ☐ |
| F.4 | 关闭面板后重开 | 草稿不残留（除非实现里明确要保留），凭证状态仍然正确 | ☐ |

### G. 回归与异常

| 编号 | 步骤 | 预期结果 | 判定 |
| --- | --- | --- | --- |
| G.1 | 把 `jiraUrl` 改成与 `casUrl` 同源的地址 | 立即报错，不发出任何请求 | ☐ |
| G.2 | 填一个非法 `jiraUrl` | 提示 `Invalid service URL`，插件不崩 | ☐ |
| G.3 | 把 `authMode` 改成非法值 | 提示 `Invalid authentication mode` | ☐ |
| G.4 | 断网后查询 | 提示网络失败，不卡死，可重试 | ☐ |
| G.5 | 在无系统密钥环的机器上保存凭证 | `persistence` 显示 `memory`，重启 Orca 后凭证失效并有提示 | ☐ |

---

## 5. 记录

| 项目 | 内容 |
| --- | --- |
| 验收人 | |
| 验收日期 | |
| Orca 版本 | |
| 插件版本 | |
| 结论 | 通过 / 不通过 |
| 未通过项 | |
