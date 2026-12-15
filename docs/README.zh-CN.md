# Mail Trigger for Orca

[English](../README.md) | **简体中文** | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | [Español](README.es.md)

![Mail Trigger](../assets/cover.png)

将任意 `IMAP` 邮箱收到的匹配邮件自动去重并路由到隔离的 Orca 工作区与 Coding Agent —— **零外部 npm 依赖、原生 Orca UI、内置系统钥匙串（`secrets:own`）凭证隔离**。

---

## 核心特性

- **极简邮箱接入与 DNS 自动探测**：只需输入邮箱地址与授权码——常见个人邮箱即时本地匹配；企业自定义域名通过 `RFC 6186 SRV` 与 `DNS MX` 记录自动识别阿里企业邮、腾讯企业邮、飞书邮箱、网易企业邮、Google Workspace、Microsoft 365 等，并支持一键**验证并保存启用**。
- **8 种界面语言与自动跟随**：支持 **简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español**，默认跟随 Orca 宿主语言，可在顶栏右上角及「邮箱与设置」随时切换，规则 Dry-Run 匹配原因与 `IMAP` 诊断提示同步本地化。
- **兼容任意 IMAP 邮箱**：内置 Gmail、Outlook / Microsoft 365、iCloud、QQ 邮箱、网易 163 / 126、阿里企业邮 / 阿里云邮箱、腾讯企业邮、飞书企业邮、网易企业邮、Fastmail、Zoho、Yahoo 及自定义 `IMAP`。
- **RFC 3501 + IDLE + RFC 2971 ID**：纯 TypeScript `IMAP` 客户端，优先采用 `IDLE` 实时推送（支持断线指数退避与定时轮询兜底），登录自动发送 `ID` 握手防止 163/126/QQ 触发 `Unsafe Login`，全程采用只读 `EXAMINE` 与 `BODY.PEEK[]`（不改写邮件已读状态）。
- **完整中文编码与附件解析**：原生支持 `RFC 2047`、`RFC 2231`、`UTF-8`、`GB18030 / GBK / GB2312`、`Big5`、`base64`、`quoted-printable` 及 HTML 回退正文，自动将经过安全路径净化的附件落盘至临时目录并传入提示词。
- **多邮箱独立监听与路由**：支持同时接入多个公司/个人 `IMAP` 邮箱（如企业邮箱接内部工单 + 个人邮箱收 GitHub 通知），每个邮箱独立维护 `IDLE` 协程、`UID` 游标、并发上限与钥匙串密码隔离（`imap.password.<id>`）。
- **多项目路由规则**：按规则顺序匹配第一条命中项；支持为不同 Orca 仓库单独绑定监听邮箱来源、发件人白名单、主题/正文关键词、去重正则、基准分支、Agent 与自定义 Prompt 模板，并提供面板内 **Dry-Run 试算**。
- **去重与并发保护**：首次启动自动跳过历史存量邮件；结合正则捕获组（如 `ISSUE-(\d+)`）、`Message-ID` 与工作区查重，配合最大并发上限保护本机资源。
- **默认安全防御**：
  - 邮箱密码仅存储在系统钥匙串（`secrets:own`）中，绝不写入明文 `orca.storage`。
  - 每条规则强制要求配置**发件人白名单**（完整邮箱或 `@domain`）。
  - 外部邮件正文在注入 Agent 提示词时隔离在 `<untrusted_email_data>` 围栏内，防止提示词注入。
  - 新建规则默认使用 `plan-first` 策略（先调研并拟定方案，等待人工确认后再修改代码）。

---

## 3 步快速开始

1. **安装插件**：在终端执行 `orca plugin install dengsixue-stack/mail-trigger`。
2. **接入邮箱**：打开 Orca **Mail Trigger** 面板，填写邮箱地址与授权码 / 应用专用密码，点击**验证并保存启用**。
3. **配置路由规则**：前往**规则**标签页绑定目标 Orca 项目与发件人白名单，使用内置 **Dry-Run** 试算验证无误后即可开始实时监听。

---

## 常见邮箱授权码说明

| 邮箱服务商 | Host | Port | Security | 获取授权码方式 |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | `993` | SSL/TLS | 开启两步验证后，在 Google 账号安全设置中生成应用专用密码（App Password） |
| **Outlook / 365** | `outlook.office365.com` | `993` | SSL/TLS | 开启 IMAP 访问；启用 MFA 时请生成应用密码（组织邮箱需管理员放行客户端访问） |
| **iCloud Mail** | `imap.mail.me.com` | `993` | SSL/TLS | 在 Apple ID 账户安全设置中生成「App 专用密码」 |
| **QQ 邮箱** | `imap.qq.com` | `993` | SSL/TLS | 在「设置 → 账户」开启 IMAP/SMTP 服务并使用 16 位授权码（插件自动发 `RFC 2971 ID`） |
| **网易 163 / 126** | `imap.163.com` / `imap.126.com` | `993` | SSL/TLS | 开启 IMAP/SMTP 后使用客户端授权密码（已自动发送 `ID` 握手防 `Unsafe Login`） |
| **阿里企业邮箱** | `imap.qiye.aliyun.com` | `993` | SSL/TLS | 在「账户与安全 → 三方客户端安全密码」生成专用密码（输入企业邮箱自动 `MX` 识别） |
| **腾讯企业邮** | `imap.exmail.qq.com` | `993` | SSL/TLS | 在邮箱安全设置中开启并生成三方客户端专用密码 |
| **飞书企业邮** | `imap.feishu.cn` | `993` | SSL/TLS | 在飞书邮箱设置启用三方客户端登录并生成专用密码 |
| **网易企业邮** | `imap.qiye.163.com` | `993` | SSL/TLS | 在客户端设置开启 IMAP 并使用生成的客户端授权密码 |
| **自定义 IMAP** | 任意自建域名 | `993` / `143` | TLS / STARTTLS | 展开高级连接参数，填写任何标准 `RFC 3501` IMAP 服务器地址与端口 |

---

## 安装与开发

### 从 GitHub 安装（Orca CLI）

```bash
orca plugin install dengsixue-stack/mail-trigger
```

### 本地校验与调试

```bash
# 1. 校验插件清单与资源大小限制
orca plugin validate . --json

# 2. 运行单元测试、IMAP 模拟服务端、Worker 与 UI 面板测试
orca plugin test .

# 3. 渲染多状态声明式 UI 快照场景
orca plugin check . --json

# 4. 检查插件包文件数量、体积与权限声明
orca plugin inspect . --json

# 5. 预览授权提示并本地加载调试
orca plugin dev load .
```

---

## 许可证

[MIT](../LICENSE)
