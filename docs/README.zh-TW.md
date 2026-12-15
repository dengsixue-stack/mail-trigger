# Mail Trigger for Orca

[English](../README.md) | [简体中文](README.zh-CN.md) | **繁體中文** | [日本語](README.ja.md) | [한국어](README.ko.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | [Español](README.es.md)

![Mail Trigger](../assets/cover.png)

將任意 `IMAP` 信箱收到的符合條件郵件自動去重，並路由至隔離的 Orca 工作區與 Coding Agent —— **零外部 npm 相依性、原生 Orca UI、內建系統鑰匙圈（`secrets:own`）憑證隔離**。

---

## 核心特色

- **極簡信箱設定與 DNS 自動偵測**：僅需輸入電子郵件地址與應用程式密碼——常見個人信箱即時比對；企業自訂網域會透過 `RFC 6186 SRV` 與 `DNS MX` 紀錄自動辨識阿里企業郵、騰訊企業郵、飛書信箱、網易企業郵、Google Workspace、Microsoft 365 等，並支援一鍵**驗證並儲存啟用**。
- **8 種介面語言與自動跟隨**：支援 **简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español**，預設跟隨 Orca 宿主語言，可從頂欄右上角或「信箱與設定」隨時切換，規則 Dry-Run 試算結果與 `IMAP` 錯誤診斷同步在地化。
- **相容任意 IMAP 服務商**：內建 Gmail、Outlook / Microsoft 365、iCloud Mail、QQ 信箱、網易 163 / 126、阿里企業郵 / 阿里雲信箱、騰訊企業郵、飛書企業郵、網易企業郵、Fastmail、Zoho、Yahoo 及自訂 `IMAP`。
- **RFC 3501 + IDLE + RFC 2971 ID**：純 TypeScript `IMAP` 用戶端，優先採用 `IDLE` 即時推送（支援斷線指數退避與輪詢備援），登入時自動發送 `ID` 握手以解決 163/126/QQ 的 `Unsafe Login` 問題，全程僅使用唯讀 `EXAMINE` 與 `BODY.PEEK[]`（不更動郵件未讀狀態）。
- **完整中日韓編碼與附件解析**：原生解碼 `RFC 2047`、`RFC 2231`、`UTF-8`、`GB18030 / GBK / GB2312`、`Big5`、`base64`、`quoted-printable` 及 HTML 回退純文字，自動將安全淨化後的附件寫入暫存目錄並附帶於提示詞中。
- **多信箱獨立監聽與路由**：支援同時接入多個公司／個人 `IMAP` 信箱，每個信箱獨立維護 `IDLE` 協程、`UID` 游標、併發上限與鑰匙圈密碼隔離（`imap.password.<id>`）。
- **多專案路由規則**：依規則順序比對第一筆符合項目；可為不同 Orca 儲存庫分別綁定來源信箱、寄件人白名單、主旨／內文關鍵字、去重正則、基準分支、Agent 與自訂 Prompt 範本，並內建面板 **Dry-Run 試算**。
- **去重與併發防護**：首次啟用自動略過歷史存量郵件；結合正則擷取群組（例如 `ISSUE-(\d+)`）、`Message-ID` 與現有工作區檢查去重，並透過最大併發上限保護本機資源。
- **預設安全防護**：
  - 密碼僅儲存於系統鑰匙圈（`secrets:own`），絕不寫入明文 `orca.storage`。
  - 每條規則皆強制設定**寄件人白名單**（完整信箱地址或 `@domain`）。
  - 外部郵件內容在傳遞給 Coding Agent 時會隔離於 `<untrusted_email_data>` 圍欄內。
  - 新增規則預設採用 `plan-first`（先調查並擬定方案，待人工確認後再修改程式碼）。

---

## AI 一鍵安裝設定提示詞

將下方提示詞貼給你的 AI 編程助手（**Orca Agent / Claude Code / Codex / Antigravity / Cursor**），即可自動引導完成安裝、代理檢查與規則設定：

```text
請幫我安裝並設定 Orca 的 Mail Trigger 郵件觸發外掛（dengsixue-stack/mail-trigger）：

1. 檢查並安裝外掛：先執行 `orca plugin list --json` 檢查是否已安裝；未安裝時執行 `orca plugin install dengsixue-stack/mail-trigger --json`。若回傳 `approval_required`，請先向我說明外掛申請的權限與來源並經我同意後，再附帶 `--approve <fingerprint>` 完成安裝。
2. 檢查專案與網路：執行 `orca project list --json` 查看我現有的 Orca 儲存庫，詢問我要接入哪些信箱（支援多信箱同時監聽），並判斷連線 Gmail / Outlook 是否需要本機 SOCKS5/HTTP 代理。
3. 開啟面板並引導設定：執行 `orca plugin open <pluginKey>` 開啟右側 Mail Trigger 面板，依信箱類型指引我取得應用程式專用密碼 / 授權碼（僅填入面板鑰匙圈，勿寫入明文檔案）；如需代理請提醒我在「進階連線參數」點擊「偵測系統代理」；最後協助建立第一條規則的寄件人白名單、目標專案與 `plan-first` 安全策略。
4. 確認運作狀態：完成連線啟用後，檢查 `orca plugin logs <pluginKey>` 與外掛執行狀態，確認無錯誤並正常進入監聽。
```

---

## 3 步驟快速開始

1. **安裝外掛**：執行 `orca plugin install dengsixue-stack/mail-trigger`。
2. **連接信箱**：開啟 Orca 的 **Mail Trigger** 面板，輸入郵件地址與授權碼／應用程式密碼後，點擊**驗證並儲存啟用**。
3. **建立路由規則**：前往**規則**分頁，綁定目標 Orca 專案與寄件人白名單，使用內建 **Dry-Run** 測試確認後即可啟動即時監聽。

---

## 常見信箱授權碼設定說明

| 信箱服務商 | Host | Port | Security | 取得授權碼／應用程式密碼方式 |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | `993` | SSL/TLS | 開啟兩步驟驗證後，於 Google 帳戶安全性設定產生「應用程式密碼（App Password）」 |
| **Outlook / 365** | `outlook.office365.com` | `993` | SSL/TLS | 啟用 IMAP 存取；若啟用 MFA 請建立應用程式密碼（企業組織須由管理員允許用戶端存取） |
| **iCloud Mail** | `imap.mail.me.com` | `993` | SSL/TLS | 於 Apple ID 帳號安全設定中產生「App 專用密碼」 |
| **QQ 信箱** | `imap.qq.com` | `993` | SSL/TLS | 於「設定 → 帳戶」開啟 IMAP/SMTP 服務並使用 16 位授權碼（外掛將自動送出 `RFC 2971 ID`） |
| **網易 163 / 126** | `imap.163.com` / `imap.126.com` | `993` | SSL/TLS | 開啟 IMAP/SMTP 並使用用戶端授權密碼（已自動處理 `ID` 握手防止 `Unsafe Login`） |
| **阿里企業郵** | `imap.qiye.aliyun.com` | `993` | SSL/TLS | 於「帳戶與安全 → 第三方用戶端安全密碼」產生專用密碼（輸入企業信箱會自動 `MX` 辨識） |
| **騰訊企業郵** | `imap.exmail.qq.com` | `993` | SSL/TLS | 於信箱安全設定中啟用並產生用戶端專用密碼 |
| **飛書企業郵** | `imap.feishu.cn` | `993` | SSL/TLS | 於飛書信箱設定啟用第三方用戶端登入並產生專用密碼 |
| **網易企業郵** | `imap.qiye.163.com` | `993` | SSL/TLS | 於用戶端設定開啟 IMAP 並使用產生的授權密碼 |
| **自訂 IMAP** | 任意自建網域 | `993` / `143` | TLS / STARTTLS | 展開進階連線參數以填入任何標準 `RFC 3501` IMAP 伺服器 |

---

## 安裝與本地開發

### 從 GitHub 安裝（Orca CLI）

```bash
orca plugin install dengsixue-stack/mail-trigger
```

### 本地驗證與測試

```bash
# 1. 驗證外掛清單與資源限制
orca plugin validate . --json

# 2. 執行單元測試、IMAP 模擬伺服器、Worker 與面板測試
orca plugin test .

# 3. 驗證多語系與多狀態 UI 渲染場景
orca plugin check . --json

# 4. 檢查檔案數量、體積與權限清單
orca plugin inspect . --json

# 5. 檢視權限授權提示並於本地載入
orca plugin dev load .
```

---

## 授權條款

[MIT](../LICENSE)
