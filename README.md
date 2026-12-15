# Mail Trigger for Orca

**English** | [简体中文](docs/README.zh-CN.md) | [繁體中文](docs/README.zh-TW.md) | [日本語](docs/README.ja.md) | [한국어](docs/README.ko.md) | [Deutsch](docs/README.de.md) | [Français](docs/README.fr.md) | [Español](docs/README.es.md)

![Mail Trigger](assets/cover.png)

Turn matching IMAP emails into deduplicated, isolated Orca workspaces and coding-agent tasks — works with **any IMAP mailbox**, zero npm dependencies, native Orca UI, and OS keyring secret isolation (`secrets:own`).

---

## Features

- **Zero-friction email setup & DNS auto-discovery**: Just enter your email address and app password — consumer mailboxes are recognized synchronously, while custom corporate domains are automatically resolved via `RFC 6186 SRV` and `DNS MX` records (Alibaba Enterprise Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Google Workspace, Microsoft 365, and more) with one-click **Verify, Save & Enable**.
- **8 UI languages + Auto host detection**: Supports **简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español**, automatically following your Orca host language with quick switching from the top bar or Mailbox Settings, plus localized rule Dry-Run reasons and IMAP error diagnostics.
- **Works with any IMAP provider**: Built-in presets for Gmail, Outlook / Microsoft 365, iCloud Mail, QQ Mail, NetEase 163 / 126, Alibaba Enterprise Mail / Aliyun Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Fastmail, Zoho, Yahoo, and Custom IMAP.
- **RFC 3501 + IDLE + RFC 2971 ID**: Pure TypeScript IMAP client preferring real-time `IDLE` push with exponential backoff and polling fallback, automatic RFC 2971 `ID` handshake to avoid `Unsafe Login` errors on 163/126/QQ, and strictly read-only `EXAMINE` + `BODY.PEEK[]` without altering unread flags.
- **Full CJK & MIME decoding + attachments**: Natively parses `RFC 2047`, `RFC 2231`, `UTF-8`, `GB18030 / GBK / GB2312`, `Big5`, `base64`, `quoted-printable`, and HTML fallback bodies, saving sanitized attachments to temporary disk paths and referencing them in prompts.
- **Multi-mailbox isolation & routing**: Connect multiple work and personal IMAP mailboxes simultaneously — each mailbox maintains its own `IDLE` loop, `UID` cursor, concurrency limit, and OS keyring password key (`imap.password.<id>`). Bind each rule to a specific mailbox or match across all enabled mailboxes.
- **Multi-project routing rules**: First matching enabled rule wins. Bind each Orca repository to its own source mailbox, sender allowlist, subject/body keywords, dedup regex, base branch, coding agent, and custom prompt template, with an in-panel **Dry-Run** tester.
- **Deduplication & concurrency guard**: Skips historical backlog emails when first enabled, deduplicates via regex capture groups (such as `ISSUE-(\d+)`), `Message-ID`, and existing workspaces, and enforces max concurrency limits.
- **Security by default**:
  - Passwords are stored exclusively in your OS keyring (`secrets:own`), never in plaintext `orca.storage`.
  - Every rule requires an explicit **sender allowlist** (exact email address or `@domain`).
  - Untrusted external email content is wrapped inside `<untrusted_email_data>` fences before reaching coding agents.
  - New rules default to `plan-first` (investigate and propose a plan before making edits).

---

## AI One-Click Setup Prompt

Copy and paste the prompt below into your coding agent (**Orca Agent / Claude Code / Codex / Antigravity / Cursor**) to install and configure **Mail Trigger** step by step:

```text
Help me install and configure the Mail Trigger Orca plugin (dengsixue-stack/mail-trigger):

1. Check & install: Run `orca plugin list --json` to see if `mail-trigger` is installed. If not, run `orca plugin install dengsixue-stack/mail-trigger --json`. When `approval_required` is returned, summarize the publisher (`dengsixue-stack`) and requested capabilities (`workspace:read/write/create`, `agent:launch`, `notifications:show`, `storage:own`, `secrets:own`), and ask my permission before re-running with `--approve <fingerprint>`.
2. Inspect projects & network: Run `orca project list --json` to list my Orca repositories, and check whether my email provider (e.g., Gmail/Outlook vs. QQ/163/Alibaba/Tencent/Feishu) needs a local SOCKS5/HTTP proxy.
3. Open & guide setup: Run `orca plugin open <pluginKey>` to open Mail Trigger in Orca's right sidebar. Ask me for:
   - My email address(es) (supports multiple mailboxes) and show me where to get an App Password / authorization code (never ask me to save passwords in plaintext files);
   - If I use Gmail/Outlook behind a proxy, remind me to click "Detect Proxy" under Advanced Connection Settings;
   - Which Orca project(s) and sender allowlist (e.g., `notifications@github.com` or `@company.com`) to bind, keeping new rules on `plan-first` mode by default.
4. Verify: Once I click "Verify, Save & Enable", check `orca plugin logs <pluginKey>` and `orca plugin list --json` to confirm it is running cleanly.
```

---

## 3-Step Quick Start

1. **Install the plugin** via Orca CLI: `orca plugin install dengsixue-stack/mail-trigger`
2. **Connect your mailbox**: Open the **Mail Trigger** panel, enter your email address and app password / authorization code, then click **Verify, Save & Enable**.
3. **Create a routing rule**: Go to the **Rules** tab, bind a target Orca project and sender allowlist, verify behavior with the built-in **Dry-Run** tester, and start listening.

---

## Mailbox App Password Setup

| Provider | Host | Port | Security | App Password Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | `993` | SSL/TLS | Enable 2-Step Verification and generate an App Password in your Google Account security settings |
| **Outlook / 365** | `outlook.office365.com` | `993` | SSL/TLS | Enable IMAP access; use an App Password if MFA is enabled (org policies must allow IMAP client access) |
| **iCloud Mail** | `imap.mail.me.com` | `993` | SSL/TLS | Generate an App-Specific Password in Apple ID Account Security |
| **QQ Mail** | `imap.qq.com` | `993` | SSL/TLS | Enable IMAP/SMTP under Settings → Account and use the 16-char authorization code (`RFC 2971 ID` sent automatically) |
| **NetEase 163 / 126** | `imap.163.com` / `imap.126.com` | `993` | SSL/TLS | Enable IMAP/SMTP and use your client authorization code (auto `ID` handshake prevents `Unsafe Login`) |
| **Alibaba Enterprise Mail** | `imap.qiye.aliyun.com` | `993` | SSL/TLS | Enable Third-Party Client Security Password under Account & Security (auto-detected via DNS `MX`) |
| **Tencent Enterprise Mail** | `imap.exmail.qq.com` | `993` | SSL/TLS | Generate a client-specific password in your mailbox security settings |
| **Feishu / Lark Mail** | `imap.feishu.cn` | `993` | SSL/TLS | Enable third-party client login in Feishu Mail settings and generate a dedicated password |
| **NetEase Enterprise Mail** | `imap.qiye.163.com` | `993` | SSL/TLS | Enable IMAP in client settings and authenticate with your generated client password |
| **Custom IMAP** | Any domain | `993` / `143` | TLS / STARTTLS | Expand advanced connection settings to configure any standard RFC 3501 IMAP server |

---

## Installation & Development

### Install from GitHub (Orca CLI)

```bash
orca plugin install dengsixue-stack/mail-trigger
```

### Local Development & Verification

```bash
# 1. Validate manifest and assets
orca plugin validate . --json

# 2. Run unit, IMAP mock server, worker & UI panel tests
orca plugin test .

# 3. Render declarative UI scenarios
orca plugin check . --json

# 4. Inspect package footprint and requested capabilities
orca plugin inspect . --json

# 5. Review approval prompt and load locally
orca plugin dev load .
```

---

## License

[MIT](LICENSE)
