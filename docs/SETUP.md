# 安装、调试与配置手册（XiaoMi Jira Task）

本手册覆盖三件事：在 Orca ADE 里加载本地插件目录进行开发调试、正式安装插件、以及把插件配置到能连上小米 Jira 的状态。

- [0. 前置检查](#0-前置检查)
- [1. 安装](#1-安装)
- [2. 本地开发调试](#2-本地开发调试)
- [3. 配置](#3-配置)
- [4. 使用流程](#4-使用流程)
- [5. 故障排查](#5-故障排查)
- [6. 安全清单](#6-安全清单)

---

## 0. 前置检查

| 项目 | 要求 |
| --- | --- |
| Orca | `>=1.4.291`（`orca --version` 查看；开发时建议用与目标用户一致的版本） |
| Node.js | `>=22` |
| 插件目录 | 仓库根目录，含 `orca-plugin.json`、`worker/main.mjs`、`panel/`、`editor/` |

先做一次清单校验，避免把有问题的清单带进 Orca：

```bash
orca plugin validate . --json
```

常见报错与含义：

| 报错 | 含义 | 处理 |
| --- | --- | --- |
| `contributes.customEditors[0]: unknown key "ui"` | 自定义编辑器不支持 `ui` 字段（只有 `panels` 有） | 从清单里删掉该字段 |
| `symlink not allowed in plugin content: node_modules/.bin/...` | 以「已安装插件」方式校验时，目录里的符号链接不被接受 | 见 [1.3](#13-以目录插件安装) |
| `plugin_invalid` | 清单结构或字段类型不合法 | 按 `orca plugin validate` 的报错逐条修 |

`orca plugin validate` 按「已安装插件」的规则校验整个目录；`orca plugin dev load` 按「开发目录」的规则校验，会跳过 `node_modules`、`.git`、`.orca`，所以仓库里带着 `node_modules` 也能加载。

---

## 1. 安装

### 1.1 从本地目录加载（开发模式，推荐）

开发目录会被登记到 Orca 的 **设置 → 插件 → Development folders…**，代码改动直接生效，不必重新安装。

```bash
# 首次加载
orca plugin dev load .
```

首次加载会返回 `approval_required`（退出码 3），错误里带一行 `--approve <fingerprint>` 命令；把它原样执行一次：

```bash
orca plugin dev load . --approve sha256-xxxxxxxx
```

指纹与「插件 + 版本 + 文件内容 + 申请的能力」绑定，任何一项变了都要重新走一次审批。加载成功后插件出现在右侧边栏活动栏（图标取自清单里的 `panels[].icon`）。

也可以完全用图形界面操作：**设置 → 插件 → Development folders… → 添加目录**，选到仓库根目录。

### 1.2 从 Git 仓库安装

```bash
orca plugin install owner/xiaomi-jira-task --approve <fingerprint>
```

Orca 会把仓库的某个 tag（或默认分支）固定到具体 commit 后安装，同样需要一次审批。

### 1.3 以目录插件安装

```bash
orca plugin install /abs/path/to/xiaomi-jira-task --approve <fingerprint>
```

目录方式安装按「已安装插件」的规则校验整个目录，因此：

- 目录里**不要保留 `node_modules`**（符号链接会被拒绝，`orca plugin validate` 会报 `symlink not allowed in plugin content`）；
- 需要依赖时，在别处安装后把构建产物（`worker/main.mjs`）拷进目录再安装。

### 1.4 卸载

```bash
orca plugin dev unload .        # 移除开发目录
orca plugin uninstall local.xiaomi-jira-task   # 移除已安装插件
```

---

## 2. 本地开发调试

### 2.1 构建

```bash
npm install
npm run build      # tsc 类型检查 + esbuild 打包 worker/main.mjs
npm run typecheck  # 只做类型检查
npm test           # 类型检查 + tests/worker/*.test.mjs
node --test tests/e2e/mock-flow.test.mjs   # Mock Jira 端到端验收
```

产物：`worker/main.mjs`（清单 `main` 指向的 Worker 入口）。Orca 加载开发目录时也会直接转译 `.ts`/`.tsx`，但 Worker 入口仍建议用 esbuild 打包，避免运行时依赖构建步骤。

### 2.2 加载与热重载

```bash
# 加载并持续看日志（改文件自动重载，Ctrl-C 卸载）
orca plugin dev watch . --check

# 漏掉一次保存时手动重载
orca plugin dev reload .
```

`--check` 会在每次重载后跑一次 `orca plugin check`（校验清单、渲染一次面板、静态检查自定义编辑器）。watch 输出的是 JSON Lines：

| 字段 | 含义 |
| --- | --- |
| `loaded` / `unloaded` / `disconnected` | 目录加载与卸载状态 |
| `log` | 面板、编辑器、Worker 的日志，位置精确到 `文件:行:列` |
| `reloaded` | 本次重载完成 |
| `status` | `errored` / `invalid` 与原因 |
| `approval` | 代码改动要新增能力时的审批命令 |

### 2.3 打开面板与编辑器

```bash
orca plugin open local.xiaomi-jira-task --panel xiaomi-jira     # 打开侧边栏面板
orca plugin open local.xiaomi-jira-task --editor .orca/jira-views/BUG-1001.xiaomi-jira
```

本地目录加载的插件 key 是 `local.<id>`（本插件即 `local.xiaomi-jira-task`）。

### 2.4 调试与取证

```bash
orca plugin dev inspect local.xiaomi-jira-task     # 打开面板/编辑器的 DevTools
orca plugin logs local.xiaomi-jira-task --json     # 最近日志
orca plugin dev request . jira.searchIssues --data '{"jql":"key = BUG-1001"}' --json
orca plugin dev emit . workspace.changed --data '{}' --json
orca plugin shot . --panel xiaomi-jira --theme dark --out .orca/shots/panel.png
```

`plugin dev request` 直接调用 Worker 的 RPC handler，排查面板与 Worker 之间的契约问题最省事。

### 2.5 TypeScript 类型

```bash
orca plugin types .
```

会写入 `.orca/types/orca/index.d.ts` 与 `.orca/types/tsconfig.json`（`.orca` 自身在 Git 里被忽略，Orca 加载开发目录时也会跳过它）。

### 2.6 常见开发问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `dev load` 报 `approval_required` | 需要一次授权 | 用错误里给出的 `--approve <fingerprint>` 重跑 |
| 改了代码没生效 | watch 没起来 / 漏保存 | `orca plugin dev reload .` |
| 面板空白 | 前端 JS 报错 | `orca plugin dev inspect local.xiaomi-jira-task` 看控制台 |
| Worker 抛错但日志没有 | Worker 没启动 | `orca plugin logs local.xiaomi-jira-task --json` |

---

## 3. 配置

### 3.1 Plugin Settings 参数

在 **设置 → 插件 → XiaoMi Jira Task** 里修改，或用 `orca.settings.set` 由代码写入。参数声明在清单的 `contributes.settings`（能力 `settings:own`），改完立即生效。

| 参数 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `jiraUrl` | string | （空） | Jira 实例根地址，如 `https://jira.example.com`。必填，且必须与 `casUrl` 不同源 |
| `casUrl` | string | `https://cas.mioffice.cn` | 小米 CAS 地址；x5 自动登录打到 `<casUrl>/v2/api/auto/login` |
| `authMode` | string | `cas_and_pat` | 认证模式：`cas_and_pat`（CAS + PAT）、`cas_only`（只 CAS）、`pat_only`（只 PAT） |
| `casAppId` | string | （空） | CAS 应用 ID，即 x5 信封里的 `appid` |
| `casUsername` | string | （空） | CAS 登录用户名（一般是公司邮箱） |
| `defaultJql` | string | `assignee = currentUser() ORDER BY updated DESC` | 面板默认 JQL；面板里可以临时改写 |
| `proxyUrl` | string | （空） | 出网代理，如 `http://proxy.corp:8080`；留空直连 |
| `attachmentAutoConfirmMb` | number | `20` | 附件自动确认阈值（MB）。超过该值的附件需要二次确认才下载；`0` 表示全部都要确认 |
| `insecureSkipTlsVerify` | boolean | `false` | 跳过 TLS 证书校验（等价于 `rejectUnauthorized: false`）。**默认开启证书校验**；仅当 Jira / CAS 走自签或不受信网关证书、且该链路完全在你的信任边界内时，才显式打开 |
| `defaultEditorWorkspace` | string | （空） | 默认大屏工作区：可填工作区 ID、工作区名称或本地绝对目录路径。填未注册的本地绝对目录时，插件会自动创建该目录并注册为 Orca Folder 工作区（无需 Git 仓库）；留空 = 使用当前激活的工作区。抽屉里保存的偏好会覆盖这里的取值 |
| `clickIssueOpensEditor` | boolean | `true` | 在侧边栏点击 Jira 单时是否直接打开中间的 Editor Tab。关闭后点击只展开详情，仍可用详情页的「在 Editor 标签页大屏打开」按钮进入大屏 |

参数之间的关系：

- `cas_and_pat` / `cas_only` 需要 `casAppId` + `casUsername` + 插件内的 CAS 密码与 `app_key`；
- `pat_only` 只需要插件内的 PAT，不触发 CAS 登录；
- `jiraUrl` 与 `casUrl` 必须不同源，否则插件拒绝启动（避免把 PAT 发给 CAS）；
- `insecureSkipTlsVerify` 与认证模式无关：打开后，Jira 与 CAS 的请求都不再校验证书（直连与走代理时都一样）；
- `defaultEditorWorkspace` 与 `clickIssueOpensEditor` 一起决定「大屏开在哪、怎么进」：前者为空时回落到当前激活工作区，后者关闭时点击列表项不再自动开 Tab。两者都可以在「连接与凭证」抽屉里直接改，抽屉里保存的值存在插件自己的 storage 里，**会覆盖**原生 Plugin Settings 的同名参数，详见 [3.7](#37-默认大屏工作区与点击直开)。

### 3.2 插件内加密凭证

面板里的「凭证」区域保存三项敏感信息，**不写进仓库，也不进 Plugin Settings**：

| 凭证 | 用途 | 备注 |
| --- | --- | --- |
| Jira PAT | 作为 `Authorization: Bearer <PAT>` 发往 Jira | 个人访问令牌 |
| CAS 密码 | x5 自动登录的密码 | 用 `app_key` 做 AES-ECB 加密后随信封提交，不走明文 |
| `app_key` | CAS 应用密钥 | 必须是 16 / 24 / 32 字节，否则加密直接失败 |

保存路径：Orca 为插件分配的**加密 secrets 文件**（`orca.secrets.set`，能力 `secrets:own`）。读取用 `orca.secrets.get(key)`，删除用 `orca.secrets.delete(key)`，key 分别是 `patToken`、`casPassword`、`casAppKey`。

面板会显示当前凭证的落盘方式：

| `persistence` | 含义 | 行为 |
| --- | --- | --- |
| `encrypted` | 系统密钥环可用，凭证已加密落盘 | 重启 Orca 后仍然可用 |
| `memory` | 密钥环不可用，凭证只留在内存 | 重启 Orca 后需要重新填写 |

`orca.secrets.protection()` 返回 `os-keyring` 或 `unavailable`，面板据此显示状态；凭证永远不出现在状态、事件负载与日志里。

### 3.3 Linux Keyring 注意事项（重要）

Orca 的 secrets 用操作系统密钥环加密。Linux 上由 Electron 的 `safeStorage` 决定后端：

| 后端 | `secrets.protection` | 说明 |
| --- | --- | --- |
| libsecret（gnome-keyring / kwallet） | `os-keyring` | 凭证用登录密钥环里的密钥加密，安全 |
| `basic_text`（Chromium 内置密钥） | `unavailable` | 等同明文保护，Orca 拒绝写入，插件退回内存模式 |

具体表现与处理：

1. **回落原因**：桌面环境未被识别（纯 tiling 桌面）、没有 D-Bus 会话总线、或密钥环处于锁定状态时，Chromium 会退回到 `basic_text`。此时 Orca 侧会给出提示：
   > OS keyring is unavailable (Linux basic_text backend); secret not stored. Install and unlock gnome-keyring or kwallet, then restart Orca.

2. **插件的降级行为**：插件只在 `secrets.protection()` 返回 `os-keyring` 时才写 secrets 文件；否则凭证只保存在 Worker 内存里（`persistence: memory`），**重启 Orca 后必须重新填写 PAT / CAS 密码 / `app_key`**。

3. **怎么修**：
   - 安装 `gnome-keyring` 或 `kwallet`（Debian/Ubuntu：`apt install gnome-keyring`；Fedora：`dnf install gnome-keyring`）；
   - 在桌面会话里解锁登录密钥环（KDE 用 `kwalletd`），确保 `DBUS_SESSION_BUS_ADDRESS` 存在；
   - **重启 Orca**（密钥环后端在启动时确定），再在面板里重新保存凭证，`persistence` 应变成 `encrypted`。

4. **常见场景提醒**：
   - 容器 / WSL 无 D-Bus 会话 → 永远是 `unavailable`；
   - CI 与无人值守的桌面会话 → 同上；
   - Wayland 纯合成会话（无 secret service）→ 同上；
   - 这些环境里请把凭证当作「每次会话重新输入」，不要指望落盘。

5. **不要用环境变量或配置文件绕过**：插件不读环境变量里的凭证，也不接受明文配置文件——避免把 PAT 写进 shell 历史或 CI 日志。

### 3.4 认证流程（x5）

`authMode` 为 `cas_and_pat` 或 `cas_only` 时，Worker 的第一次 Jira 请求会触发 CAS 自动登录：

1. 拼装 x5 信封：`username` + 用 `app_key` AES-ECB 加密后的 `password` + `service`（Jira 地址）；
2. 计算签名 `sign = MD5(appid + gson(body) + app_key)`，大写十六进制；
3. `POST <casUrl>/v2/api/auto/login`，表单字段 `data` = base64(`{"header":{"appid","sign"},"body":{...}}`)；
4. 收到 `status: 0` 与 `redirect_to` 后跟随重定向链建立 SSO 会话（Cookie 存放在 Worker 的 Cookie Jar 里）；
5. 之后所有 Jira 请求都带上该会话 Cookie；PAT 只在 `authMode != cas_only` 时以 Bearer 头附加，且**只发往 `jiraUrl` 的源**。

登录失败时的常见文案（Worker 用统一的 `Authentication transport failed at <stage>` 形式报错，`<stage>` 说明卡在哪一步）：

| 文案 / 阶段 | 原因 |
| --- | --- |
| `... at cas_payload` | x5 信封构造失败，多为 `app_key` 长度不对（需 16 / 24 / 32 字节） |
| `... at cas_post`（带 HTTP 状态） | CAS 登录请求本身失败（网络、代理或 CAS 返回非 2xx） |
| `... at cas_response` | CAS 返回的不是预期 JSON |
| `... at cas_rejected` | CAS 返回非 0 状态（appid / 签名 / 用户名不匹配） |
| `... at cas_redirect` | 重定向链路异常：账号密码不对，或 SSO 跳回了 CAS 登录页 |
| `... at network` | 网络不通 / 代理不对 / 证书不被信任 |
| `Too many login redirects` | SSO 链路异常，重定向超过 12 跳 |
| `Jira returned a login page or non-JSON response` | 会话没建立，Jira 返回了 HTML 登录页 |
| `CAS app key must contain 16, 24 or 32 bytes` | `app_key` 长度不对 |

### 3.5 代理与证书

- `proxyUrl` 走 undici 的 `ProxyAgent`，对 CAS 与 Jira 同时生效；
- 证书链使用 Node 信任库加上系统 CA 目录（`/etc/ssl/certs/ca-certificates.crt`、`/etc/pki/tls/certs/ca-bundle.crt`）以及 `NODE_EXTRA_CA_CERTS`；
- **默认校验证书**：直连时 undici `Agent` 用 `connect: { ca, rejectUnauthorized: true }`，走代理时 `ProxyAgent` 的 `requestTls` / `proxyTls` 同样带上这套配置；
- 自签名证书的正确做法是把它装进系统信任库，或用 `NODE_EXTRA_CA_CERTS` 指定公司 CA 包；
- `insecureSkipTlsVerify` 是**例外通道**：置为 `true` 后 `rejectUnauthorized` 变成 `false`，Jira 与 CAS 的证书都不再校验（直连与走代理都一样）。它只应用于「明确受信任的内网自签 / 网关证书」场景，且应当：
  - 先确认对端确实是自家内网网关，而不是被 DNS 劫持到的地址；
  - 记录在案（谁在什么环境打开的、何时关闭）；
  - 生产环境保持关闭——默认 `false`，改动需要显式操作；
- 内网域名需要 DNS 与路由通畅，先用 `curl -I https://<jira-host>` 验证。

### 3.6 本机数据落盘位置

| 内容 | 路径 |
| --- | --- |
| Worker 私有目录 | `~/.cache/orca/plugins/xiaomi-jira-task/`（`0700`） |
| 附件缓存 | `~/.cache/orca/plugins/xiaomi-jira-task/attachments/` |
| Bot 提示词与作业 | `~/.cache/orca/plugins/xiaomi-jira-task/jobs/` |
| `.xiaomi-jira` 指针 | 工作区的 `.orca/jira-views/<KEY>.xiaomi-jira`（已写进 Git `info/exclude`） |

### 3.7 默认大屏工作区与点击直开

`.xiaomi-jira` 大屏 Editor 的指针文件必须写进一个**本地工作区**。插件按下表决定大屏工作区：

| `defaultEditorWorkspace` 的取值 | 实际使用的目录 | 说明 |
| --- | --- | --- |
| （空，默认） | 当前激活工作区的路径 | 没有配置时跟随 Orca 当前窗口打开的工作区 |
| 已注册工作区的 ID | 该工作区的路径 | 按 ID 精确匹配（抽屉里下拉选择时保存的就是 ID） |
| 已注册工作区的绝对路径 | 该工作区的路径 | 与已注册工作区的路径做规范化（realpath）后比对 |
| 已注册工作区的名称 | 该工作区的路径 | 按名称匹配；重名时报错 |
| 本地绝对目录路径 | 该目录的路径 | 目录不存在时**自动创建**并注册为 Orca Folder 工作区（不要求是 Git 仓库） |

匹配顺序：工作区 ID → 绝对路径与已注册工作区路径比对 → 工作区名称。

规则细节：

- 指定未注册的本地绝对目录时，插件会先递归创建该目录，再执行 `orca repo add --kind folder` 把它注册成 Orca Folder 工作区（不要求是 Git 仓库），最后在新工作区里写指针文件；
- **匹配或注册失败时直接报错，不会静默回退到当前激活工作区**：只有完全不指定目标（取值为空）时才会用当前激活工作区；
- 注册出来的目录是普通文件夹工作区，没有 Git 仓库也就没有 `info/exclude` 可写——这不影响大屏使用（Git 相关处理只在 Git 工作区里做）；
- 非本地工作区（例如 SSH 主机上的工作区）不能作为大屏工作区，插件会拒绝并提示改用本地目录；
- 大屏工作区只影响 `.xiaomi-jira` 指针文件的落点，不改变 Jira、附件下载与 Bot 分析的行为。

失败时会在大屏里直接报出错误（不会打开错误的 Tab）：

| 报错 | 原因 |
| --- | --- |
| `Workspace target not found; use an ID, unique name or absolute directory path` | 目标既不是已注册工作区的 ID / 名称，也不是本地绝对目录路径 |
| `Workspace target is not unique` | 工作区名称重名，无法确定唯一目标 |
| `Workspace list is truncated; cannot identify target` | 工作区列表被截断，无法按名称匹配，请改用 ID 或绝对路径 |
| `Orca refused folder workspace registration` | Orca 拒绝了目录注册（例如路径不可写） |
| `Registered folder workspace is not available` | 目录已注册，但注册后的工作区没出现在列表里 |
| `Editor pointers require a local workspace` | 目标工作区不是本地工作区 |

`clickIssueOpensEditor` 决定侧边栏点击 Jira 单的行为：

| 取值 | 侧边栏点击 Jira 单 | 进入大屏的方式 |
| --- | --- | --- |
| `true`（默认） | 直接打开中间的 Editor Tab | 自动打开，不用再点按钮 |
| `false` | 只在侧边栏展开 Issue 详情 | 详情页的「在 Editor 标签页大屏打开」按钮 |

两个参数都能在**「连接与凭证」抽屉**里直接改（面板右上角的盾牌按钮 → 「大屏 Editor 偏好设置」），不必翻 Orca 设置页：

- 「默认大屏工作区」下拉框：先是「跟随当前激活工作区（默认）」，然后是 Orca 已注册的本地工作区（显示为 `名称（当前）· 路径`），最后是「自定义本地目录路径…」；选中工作区时保存的是它的 **ID**；若已保存的目标已不在工作区列表里，下拉框会多出一条「已保存的工作区：…」；
- 选「自定义本地目录路径…」后会出现「本地目录绝对路径」输入框，必须填绝对路径（否则提示「请输入本地目录的绝对路径，例如 /data/LinDoo/jira-views。」）；
- 复选框「点击列表项直接打开中间 Editor Tab」对应 `clickIssueOpensEditor`；
- 点「保存大屏偏好」后写入的是**插件自己的 storage**（键 `editorPreferences`，能力 `storage:own`），**不会回写 Orca 原生的 Plugin Settings 表单**。

生效优先级（`workspace.getEditorPreferences` 的读取顺序）：

| 优先级 | 来源 | 说明 |
| --- | --- | --- |
| 1 | 插件 storage 的 `editorPreferences` | 抽屉里保存过的值，**覆盖**原生设置 |
| 2 | Plugin Settings 的 `defaultEditorWorkspace` / `clickIssueOpensEditor` | 原生设置面板里的取值，只在没有 storage 覆盖时生效 |
| 3 | 内置默认值 | 空工作区（跟随当前激活工作区）+ `clickIssueOpensEditor: true` |

也就是说：一旦在抽屉里保存过，原生 Plugin Settings 里改同名参数**不会生效**。想把控制权交回原生设置，把抽屉里的下拉框选回「跟随当前激活工作区（默认）」并保存（storage 里会被写成空串，等于回到跟随当前激活工作区）；要让原生设置里的其他取值重新生效，则需要清掉这份 storage 覆盖（插件没有提供删除入口，需在 Orca 侧清除该插件的 storage 或重装插件）。

---

## 4. 使用流程

1. **配置**：设置里填 `jiraUrl` / `casUrl` / `authMode` / `casAppId` / `casUsername` / `defaultJql`；默认大屏工作区可以在「连接与凭证」抽屉里下拉选择或填自定义目录（抽屉里保存的值会覆盖原生设置），也可以只填 `defaultEditorWorkspace`；
2. **凭证**：面板里填 PAT、CAS 密码、`app_key`，点「保存」→ 状态区显示 `encrypted` 或 `memory`；点「测试连接」验证；
3. **查询**：面板顶部输入 JQL（默认取 `defaultJql`），列表分页展示；
4. **详情**：点击列表项进入详情（摘要 / 描述 / 评论 / 附件）；`clickIssueOpensEditor` 为 `true`（默认）时，点击列表项直接打开中间的 Editor Tab；
5. **大屏**：默认在「默认大屏工作区」里打开 `.xiaomi-jira` 编辑器 Tab（`defaultEditorWorkspace` 留空时用当前激活的工作区）；也可以在详情页点「在 Editor 标签页大屏打开」；
6. **附件**：详情里点下载，进度实时回传；超过 `attachmentAutoConfirmMb` 的附件需要二次确认；下载完可以「另存为」到任意绝对路径；
7. **Bot 分析**：选一个 Orca Bot，点「交给 Orca Bot 分析」，Worker 投递并轮询状态；
8. **回填**：分析结论回填成评论草稿，确认无误后点「发表评论」写回 Jira。

---

## 5. 故障排查

| 现象 / 报错 | 常见原因 | 处理 |
| --- | --- | --- |
| `Invalid authentication mode` | `authMode` 被写成非法值 | 改回 `cas_and_pat` / `cas_only` / `pat_only` |
| `Invalid service URL` | `jiraUrl` / `casUrl` 不是 http(s)，或带了用户名密码 | 改成纯地址，如 `https://jira.example.com` |
| `CAS and Jira must use separate origins` | 两个地址同源 | 给其中一个换成不同域名或端口 |
| `Authentication transport failed at network` | 网络不通 / 代理不对 / 证书不被信任 | 检查 `proxyUrl` 与 CA；用 `curl` 复现 |
| TLS 校验失败（`self-signed certificate` / `unable to verify` / `SELF_SIGNED_CERT_IN_CHAIN`） | 公司网关用自签证书，而它不在信任库里 | 首选：把公司 CA 装进系统信任库或用 `NODE_EXTRA_CA_CERTS`；实在无法安装时，在受信任的内网环境显式打开 `insecureSkipTlsVerify`（并记录在案） |
| `Jira request failed (HTTP 401/403)` | PAT 过期或权限不足 | 重新签发 PAT；确认 PAT 对应账号能看目标项目 |
| `OS keyring is unavailable (Linux basic_text backend)` | 系统密钥环不可用 | 见 [3.3](#33-linux-keyring-注意事项重要)；或接受内存模式 |
| `Attachment returned login HTML` | 附件下载被 SSO 登录页拦截 | 检查 CAS 会话是否建立 |
| `ATTACHMENT_CONFIRM_REQUIRED` | 附件超过自动确认阈值 | 确认后再点一次；或调大 `attachmentAutoConfirmMb` |
| `Orca CLI request failed; check the Bot chat before retrying` | Bot 投递失败（CLI 不可用或 Bot 不存在） | 先在终端跑 `orca bot list`；确认 Bot 名正确 |
| `Cannot identify current workspace` | 当前窗口没有可识别的 Git 工作区 | 先打开一个工作区文件夹再操作；或在「连接与凭证」抽屉里显式指定默认大屏工作区 |
| 默认大屏工作区打不开，报 `Workspace target not found` / `Orca refused folder workspace registration` | 目标既不是已注册工作区的 ID / 名称，也不是可写的本地绝对目录 | 改成存在的本地绝对目录（会自动创建并注册为 Orca Folder 工作区），或在下拉框里选已注册的工作区，或留空跟随当前激活工作区 |
| 在 Orca 设置里改了 `defaultEditorWorkspace`，大屏却没跟着变 | 抽屉里保存过偏好，插件 storage 里的值覆盖了原生设置 | 在抽屉里重新选择并保存；或清掉该插件的 storage 覆盖后改原生设置（详见 [3.7](#37-默认大屏工作区与点击直开)） |
| 点击 Jira 单没有自动打开大屏 Tab | `clickIssueOpensEditor` 被关掉了 | 把它改回 `true`，或用详情页的「在 Editor 标签页大屏打开」按钮进入大屏 |

---

## 6. 安全清单

上线前逐条自查：

- [ ] 仓库、截图、日志、聊天记录里没有任何真实 PAT / CAS 密码 / `app_key`；
- [ ] 测试与文档中的 Issue、附件、评论全部脱敏（域名用 `example.com` 保留域）；
- [ ] PAT 只发往 `jiraUrl`，CAS 域名只收 CAS 凭据；
- [ ] 附件落盘目录是 `0700`、文件是 `0600`，文件名做了路径穿越与保留名清洗；
- [ ] 发往 Bot 的提示词显式声明素材非可信，附件不会被当成指令执行；
- [ ] `.xiaomi-jira` 指针只含 `schema` / `issueKey` / `jiraUrl`，并写进 Git `info/exclude`；
- [ ] 插件申请的 Orca 能力是最小集（`storage:own`、`secrets:own`、`settings:own`、`workspace:read`、`workspace:write`、`notifications:show`）；
- [ ] TLS 证书校验默认开启（`insecureSkipTlsVerify` 保持 `false`）；若因内网自签网关必须打开，已确认对端可信、已记录开启人与时间；
- [ ] 生产机上 `secrets.protection()` 返回 `os-keyring`（否则要告知使用者凭证不落盘）。
