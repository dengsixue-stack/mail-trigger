# Mail Trigger for Orca

Turn matching IMAP emails into isolated Orca workspaces and coding-agent tasks — works with **any IMAP mailbox**, zero npm dependencies, and native Orca UI.

将任意 IMAP 邮箱收到的匹配邮件，自动去重并路由到指定的 Orca 项目工作区与 Coding Agent —— **零外部依赖、跨平台开箱即用、内置系统钥匙串凭证隔离**。

---

## Features / 核心特性

- **Zero-friction email setup & DNS auto-discovery / 极简邮箱接入与自动探测**：只需输入邮箱地址与授权码——个人邮箱即时匹配，企业自定义域名自动通过 RFC 6186 SRV 与 DNS MX 记录识别阿里企业邮、腾讯企业邮、飞书邮箱、网易企业邮、Google Workspace、Microsoft 365 等，并支持一键「验证并保存启用」。
- **8 UI languages + Auto host detection / 8 种界面语言与自动跟随**：支持 **简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español**，默认跟随 Orca 界面语言并在面板右上角及「邮箱与设置」中随时切换，连同 Dry-Run 匹配诊断与 IMAP 报错提示全面本地化。
- **Works with any IMAP provider / 兼容任意 IMAP 邮箱**：内置 Gmail、Outlook / Microsoft 365、iCloud、QQ 邮箱、网易 163 / 126、阿里企业邮 / 阿里云邮箱、腾讯企业邮、飞书企业邮、网易企业邮、Fastmail、Zoho、Yahoo 及自定义 IMAP。
- **RFC 3501 + IDLE + RFC 2971 ID**：内置纯 TypeScript IMAP 客户端，优先通过 `IDLE` 实时推送（支持断线指数退避与轮询降级），登录自动发送 `ID` 解决 163/126/QQ `Unsafe Login`，全程使用只读 `EXAMINE` 与 `BODY.PEEK[]`（不改写邮件已读状态）。
- **Full CJK & MIME decoding / 完整中文编码与附件支持**：原生解析 RFC 2047、RFC 2231、`UTF-8`、`GB18030 / GBK / GB2312`、`Big5`、`base64`、`quoted-printable` 及 HTML 回退正文，自动将安全净化的附件落盘到临时目录并注入提示词。
- **Multi-project routing rules / 多项目路由规则**：按顺序匹配规则，可为不同 Orca 仓库绑定不同发件人白名单、主题/正文关键词、去重正则、基准分支、Agent 与自定义 Prompt 模板；支持面板内 **Dry-Run 试算**。
- **Deduplication & Concurrency guard / 去重与并发控制**：首次开启自动跳过历史存量邮件；结合正则捕获组（如 `ISSUE-(\d+)`）、`Message-ID` 与工作区查重，结合最大并发限制保护本机资源。
- **Security by default / 默认安全防御**：
  - 密码仅存入系统钥匙串（`secrets:own`），绝不写入明文 `orca.storage`；
  - 每条规则强制要求配置**发件人白名单**（完整邮箱或 `@domain`）；
  - 外部邮件正文在注入 Agent 提示词时隔离在 `<untrusted_email_data>` 围栏内；
  - 新规则默认采用 `plan-first`（先调研并输出方案，等待确认后再改动代码）。

---

## Mailbox App Password Setup / 常见邮箱授权码说明

| Provider / 邮箱 | Host | Port | Security | Notes / 获取授权码方式 |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | `993` | SSL/TLS | 开启两步验证后在 Google 账号创建应用专用密码（App Password） |
| **Outlook / 365** | `outlook.office365.com` | `993` | SSL/TLS | 开启 IMAP 访问；若开启 MFA 请生成应用密码（组织若禁用基本认证需管理员放行） |
| **iCloud Mail** | `imap.mail.me.com` | `993` | SSL/TLS | 在 Apple ID 安全设置生成「App 专用密码」 |
| **QQ 邮箱** | `imap.qq.com` | `993` | SSL/TLS | 「设置 → 账户」开启 IMAP/SMTP 服务，使用 16 位授权码（插件自动发 RFC 2971 ID） |
| **网易 163 / 126** | `imap.163.com` / `imap.126.com` | `993` | SSL/TLS | 开启 IMAP/SMTP 使用客户端授权码（已自动处理 `ID` 握手防 `Unsafe Login`） |
| **阿里企业邮箱** | `imap.qiye.aliyun.com` | `993` | SSL/TLS | 「账户与安全 → 三方客户端安全密码」开启并生成专用密码（输入企业邮箱自动 MX 识别） |
| **腾讯企业邮** | `imap.exmail.qq.com` | `993` | SSL/TLS | 安全设置生成客户端专用密码 |
| **飞书企业邮** | `imap.feishu.cn` | `993` | SSL/TLS | 飞书邮箱设置启用三方客户端登录并生成专用密码 |
| **网易企业邮** | `imap.qiye.163.com` | `993` | SSL/TLS | 客户端设置开启 IMAP 并使用授权密码 |
| **Custom IMAP** | 自建/企业域名 | `993` / `143` | TLS / STARTTLS | 探测未覆盖时自动展开高级连接参数填写任何标准 RFC 3501 服务器 |

---

## Installation / 安装与开发

### From GitHub (Orca CLI)

```bash
orca plugin install dengsixue-stack/mail-trigger
```

### Local Development / 本地校验与调试

```bash
# 1. Validate manifest and assets / 校验插件清单与资源限制
orca plugin validate . --json

# 2. Run unit, IMAP mock server, worker & UI panel tests / 运行全部自动化测试
orca plugin test .

# 3. Render declarative UI scenarios / 验证多状态面板渲染
orca plugin check . --json

# 4. Inspect package footprint and requested capabilities / 检查文件数与权限清单
orca plugin inspect . --json

# 5. Review approval prompt and load locally / 预览权限并加载测试
orca plugin dev load .
```

## License

[MIT](LICENSE)
