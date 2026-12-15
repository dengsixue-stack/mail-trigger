# Mail Trigger for Orca

[English](../README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | **日本語** | [한국어](README.ko.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | [Español](README.es.md)

![Mail Trigger](../assets/cover.png)

任意の `IMAP` メールボックスに届いた条件一致メールを自動で重複排除し、独立した Orca ワークスペースおよび Coding Agent タスクへとルーティングします — **外部 npm 依存なし・ネイティブ Orca UI・OS キーチェーン（`secrets:own`）による認証情報隔離**。

---

## 主な機能

- **手軽なメール設定と DNS 自動検出**: メールアドレスとアプリパスワードを入力するだけで、一般的な個人向けメールは即座に一致し、独自ドメインの企業メールも `RFC 6186 SRV` と `DNS MX` レコードから Alibaba Enterprise Mail、Tencent Enterprise Mail、Feishu / Lark Mail、NetEase Enterprise Mail、Google Workspace、Microsoft 365 などを自動判別。ワンクリックで**接続確認して保存・有効化**できます。
- **8 言語 UI + ホスト言語自動追従**: **简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español** に対応。Orca ホストの表示言語を自動で検出し、ヘッダー右上や「メール設定」からいつでも切り替え可能です。ルールの Dry-Run 診断理由や `IMAP` エラーメッセージも多言語化されています。
- **あらゆる IMAP プロバイダーに対応**: Gmail、Outlook / Microsoft 365、iCloud Mail、QQ メール、NetEase 163 / 126、Alibaba Enterprise Mail / Aliyun Mail、Tencent Enterprise Mail、Feishu / Lark Mail、NetEase Enterprise Mail、Fastmail、Zoho、Yahoo、カスタム `IMAP` に対応。
- **RFC 3501 + IDLE + RFC 2971 ID**: 純粋な TypeScript 製 `IMAP` クライアントを内蔵。`IDLE` によるリアルタイムプッシュ（指数バックオフ再接続およびポーリングフォールバック付き）を優先し、163/126/QQ での `Unsafe Login` を防ぐ `RFC 2971 ID` を自動送信。読み取り専用の `EXAMINE` と `BODY.PEEK[]` を使用し、未読フラグを変更しません。
- **日本語・CJK 文字コードと MIME 添付ファイル対応**: `RFC 2047`、`RFC 2231`、`UTF-8`、`GB18030 / GBK / GB2312`、`Big5`、`base64`、`quoted-printable` および HTML フォールバック本文をネイティブ解析し、パスサニタイズ済みの添付ファイルを一時ディレクトリへ保存してプロンプトに組み込みます。
- **マルチメールボックス分離とルーティング**: 仕事用・個人用の複数 `IMAP` メールボックスを同時に接続可能。各メールボックスが独立して `IDLE` ループ、`UID` カーソル、同時実行上限、OS キーチェーン鍵（`imap.password.<id>`）を保持します。
- **複数プロジェクトのルーティングルール**: 上から順に最初に一致した有効なルールを適用。Orca リポジトリごとに受信元メールボックス、送信者許可リスト、件名/本文キーワード、重複排除正規表現、ベースブランチ、Agent、カスタムプロンプトテンプレートを設定でき、パネル内の **Dry-Run テスト**も備えています。
- **重複排除と同時実行数制御**: 初回有効化時は既存の過去メールをスキップ。正規表現のキャプチャグループ（例: `ISSUE-(\d+)`）、`Message-ID`、既存ワークスペースチェックによる重複排除と、最大同時実行数の制限によりローカル環境を保護します。
- **デフォルトでセキュア**:
  - パスワードは OS キーチェーン（`secrets:own`）にのみ保存し、平文の `orca.storage` には一切保存しません。
  - すべてのルールで**送信者許可リスト**（完全なメールアドレスまたは `@domain`）の設定を必須としています。
  - 外部メール本文は Agent プロンプトへ渡す前に `<untrusted_email_data>` フェンスで隔離します。
  - 新規ルールはデフォルトで `plan-first`（調査と修正計画を提示し、承認後に変更を実施）に設定されます。

---

## AI ワンクリック導入プロンプト

以下のプロンプトをコーディングエージェント（**Orca Agent / Claude Code / Codex / Antigravity / Cursor**）に貼り付けると、インストールからプロキシ確認・ルール作成まで対話的に案内します：

```text
Orca の Mail Trigger プラグイン（dengsixue-stack/mail-trigger）をインストールして設定してください：

1. 確認とインストール：`orca plugin list --json` で導入状況を確認し、未導入なら `orca plugin install dengsixue-stack/mail-trigger --json` を実行してください。`approval_required` が返された場合は、発行元と要求権限を私に説明して承認を得てから `--approve <fingerprint>` 付きで再実行してください。
2. プロジェクトとネットワーク確認：`orca project list --json` で利用可能な Orca リポジトリ一覧を取得し、利用予定のメールボックス（複数対応）および Gmail/Outlook 向けのローカルプロキシ要否を確認してください。
3. パネル起動と設定案内：`orca plugin open <pluginKey>` で Mail Trigger パネルを開き、アプリパスワード／認証コードの取得手順（パスワードは平文ファイルに保存せずパネルのみに入力）を案内してください。プロキシ環境では詳細設定の「システム検出」を促し、送信者許可リスト・対象プロジェクト・`plan-first` モードの初回ルール設計を手伝ってください。
4. 動作確認：接続を有効化した後、`orca plugin logs <pluginKey>` と稼働状態を確認してください。
```

---

## 3 ステップ クイックスタート

1. **プラグインをインストール**: `orca plugin install dengsixue-stack/mail-trigger`
2. **メールボックスを接続**: **Mail Trigger** パネルを開き、メールアドレスとアプリパスワード／認証コードを入力して**接続確認して保存・有効化**をクリックします。
3. **ルーティングルールを作成**: **ルール**タブで対象の Orca プロジェクトと送信者許可リストを紐付け、内蔵 **Dry-Run** テストで動作確認を行ってから監視を開始します。

---

## 主なメールサービスのアプリパスワード設定

| プロバイダー | Host | Port | Security | アプリパスワード取得方法 |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | `993` | SSL/TLS | 2 段階認証を有効化し、Google アカウントのセキュリティ設定で「アプリ パスワード」を発行 |
| **Outlook / 365** | `outlook.office365.com` | `993` | SSL/TLS | IMAP アクセスを有効化。MFA 有効時はアプリパスワードを発行（組織アカウントは管理者の許可が必要） |
| **iCloud Mail** | `imap.mail.me.com` | `993` | SSL/TLS | Apple ID のアカウントセキュリティ設定で「App 用パスワード」を作成 |
| **QQ メール** | `imap.qq.com` | `993` | SSL/TLS | 「設定 → アカウント」で IMAP/SMTP を有効化し 16 桁の認証コードを使用（`RFC 2971 ID` 自動送信） |
| **NetEase 163 / 126** | `imap.163.com` / `imap.126.com` | `993` | SSL/TLS | IMAP/SMTP を有効化しクライアント認証コードを使用（`ID` 送信で `Unsafe Login` を自動回避） |
| **Alibaba Enterprise Mail** | `imap.qiye.aliyun.com` | `993` | SSL/TLS | アカウントセキュリティからサードパーティ製クライアント用安全パスワードを発行（DNS `MX` で自動判定） |
| **Tencent Enterprise Mail** | `imap.exmail.qq.com` | `993` | SSL/TLS | メールセキュリティ設定でサードパーティクライアント専用パスワードを発行 |
| **Feishu / Lark Mail** | `imap.feishu.cn` | `993` | SSL/TLS | Feishu メール設定でサードパーティログインを有効化し専用パスワードを発行 |
| **NetEase Enterprise Mail** | `imap.qiye.163.com` | `993` | SSL/TLS | クライアント設定で IMAP を有効化し発行したクライアントパスワードを使用 |
| **カスタム IMAP** | 任意のドメイン | `993` / `143` | TLS / STARTTLS | 詳細接続設定を展開して標準的な `RFC 3501` IMAP サーバーを設定可能 |

---

## インストールとローカル開発

### GitHub からインストール (Orca CLI)

```bash
orca plugin install dengsixue-stack/mail-trigger
```

### ローカル検証・テストコマンド

```bash
# 1. マニフェストとアセット制限を検証
orca plugin validate . --json

# 2. ユニットテスト・モック IMAP サーバー・Worker・UI パネルテストを実行
orca plugin test .

# 3. 宣言的 UI シナリオのレンダリング確認
orca plugin check . --json

# 4. パッケージファイル数・サイズ・要求権限を確認
orca plugin inspect . --json

# 5. 権限承認プロンプトを確認してローカルにロード
orca plugin dev load .
```

---

## ライセンス

[MIT](../LICENSE)
