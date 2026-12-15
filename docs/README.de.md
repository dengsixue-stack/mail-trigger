# Mail Trigger for Orca

[English](../README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | **Deutsch** | [Français](README.fr.md) | [Español](README.es.md)

![Mail Trigger](../assets/cover.png)

Verwandelt passende `IMAP`-E-Mails automatisch und dedupliziert in isolierte Orca-Workspaces und Coding-Agent-Aufgaben — funktioniert mit **jedem IMAP-Postfach**, ohne npm-Abhängigkeiten, mit nativer Orca-UI und Zugangsdatenschutz über den System-Schlüsselbund (`secrets:own`).

---

## Hauptfunktionen

- **Mühelose Einrichtung & automatische DNS-Erkennung**: Einfach E-Mail-Adresse und App-Passwort eingeben — gängige Privatpostfächer werden sofort zugeordnet, Unternehmensdomains automatisch über `RFC 6186 SRV`- und `DNS MX`-Einträge (Alibaba Enterprise Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Google Workspace, Microsoft 365 u. a.) erkannt und mit einem Klick **geprüft, gespeichert und aktiviert**.
- **8 UI-Sprachen + automatische Host-Erkennung**: Unterstützt **简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español**, übernimmt standardmäßig die Sprache von Orca und lässt sich direkt in der Kopfzeile oder in den Postfach-Einstellungen umschalten — einschließlich lokalisierter Dry-Run-Diagnosen und `IMAP`-Fehlermeldungen.
- **Kompatibel mit jedem IMAP-Anbieter**: Integrierte Voreinstellungen für Gmail, Outlook / Microsoft 365, iCloud Mail, QQ Mail, NetEase 163 / 126, Alibaba Enterprise Mail / Aliyun Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Fastmail, Zoho, Yahoo sowie benutzerdefinierte `IMAP`-Server.
- **RFC 3501 + IDLE + RFC 2971 ID**: Reiner TypeScript-`IMAP`-Client mit bevorzugtem Echtzeit-`IDLE`-Push (samt exponentiellem Backoff und Polling-Fallback), automatischem `RFC 2971 ID`-Handshake gegen `Unsafe Login` bei 163/126/QQ sowie rein lesendem `EXAMINE` und `BODY.PEEK[]`, damit der Ungelesen-Status unverändert bleibt.
- **Vollständige CJK- & MIME-Dekodierung inkl. Anhängen**: Native Verarbeitung von `RFC 2047`, `RFC 2231`, `UTF-8`, `GB18030 / GBK / GB2312`, `Big5`, `base64`, `quoted-printable` und HTML-Fallback-Text; bereinigte Dateianhänge werden temporär gespeichert und im Prompt referenziert.
- **Multi-Postfach-Isolation & Routing**: Verbinden Sie mehrere geschäftliche und private `IMAP`-Postfächer gleichzeitig — jedes Postfach pflegt eine eigene `IDLE`-Schleife, einen eigenen `UID`-Cursor, ein eigenes Parallelitätslimit und einen isolierten Schlüsselbund-Schlüssel (`imap.password.<id>`).
- **Multi-Projekt-Routingregeln**: Die erste zutreffende aktive Regel greift. Pro Orca-Repository lassen sich Quellpostfach, Absender-Allowlist, Betreff-/Text-Keywords, Deduplizierungs-Regex, Basis-Branch, Agent und eigene Prompt-Vorlagen festlegen — inklusive integriertem **Dry-Run**-Tester.
- **Deduplizierung & Parallelitätslimit**: Überspringt bei Erstaktivierung vorhandene Alt-E-Mails, dedupliziert per Regex-Capture-Gruppe (z. B. `ISSUE-(\d+)`), `Message-ID` sowie vorhandenen Workspaces und begrenzt gleichzeitige Ausführungen.
- **Sicherheit ab Werk**:
  - Passwörter liegen ausschließlich im OS-Schlüsselbund (`secrets:own`), niemals unverschlüsselt in `orca.storage`.
  - Jede Regel verlangt verpflichtend eine **Absender-Allowlist** (vollständige E-Mail-Adresse oder `@domain`).
  - Externe E-Mail-Inhalte werden im Agent-Prompt sicher innerhalb von `<untrusted_email_data>`-Begrenzungen gekapselt.
  - Neue Regeln starten standardmäßig im Modus `plan-first` (erst analysieren und Plan vorschlagen, Änderungen erst nach Freigabe).

---

## AI-Setup-Prompt (Ein-Klick-Anleitung)

Kopiere den folgenden Prompt in deinen Coding-Agent (**Orca Agent / Claude Code / Codex / Antigravity / Cursor**), um **Mail Trigger** Schritt für Schritt installieren und einrichten zu lassen:

```text
Hilf mir, das Orca-Plugin Mail Trigger (dengsixue-stack/mail-trigger) zu installieren und einzurichten:

1. Prüfen & installieren: Führe `orca plugin list --json` aus. Falls nicht installiert, starte `orca plugin install dengsixue-stack/mail-trigger --json`. Bei `approval_required` fasse Herausgeber und angeforderte Berechtigungen zusammen und bitte um meine Freigabe, bevor du `--approve <fingerprint>` ausführst.
2. Projekte & Netzwerk prüfen: Liste meine Repos mit `orca project list --json` auf und prüfe, ob für Gmail/Outlook ein lokaler SOCKS5/HTTP-Proxy nötig ist.
3. Panel öffnen & einrichten: Öffne das Panel mit `orca plugin open <pluginKey>`. Frage nach meinen E-Mail-Konten (Multi-Postfach möglich), erkläre wo das App-Passwort erstellt wird (Passwörter niemals im Klartext speichern), erinnere bei Bedarf an „Erkennen“ unter den erweiterten Proxy-Einstellungen und hilf bei der ersten Regel (Absender-Allowlist, Zielprojekt, `plan-first`).
4. Verifizieren: Prüfe nach dem Aktivieren `orca plugin logs <pluginKey>` und `orca plugin list --json`.
```

---

## Schnellstart in 3 Schritten

1. **Plugin installieren**: `orca plugin install dengsixue-stack/mail-trigger`
2. **Postfach verbinden**: Im **Mail Trigger**-Panel E-Mail-Adresse und App-Passwort / Autorisierungscode eingeben und auf **Verbinden, speichern & aktivieren** klicken.
3. **Routingregel anlegen**: Im Tab **Regeln** das Ziel-Orca-Projekt samt Absender-Allowlist verknüpfen, mit dem **Dry-Run**-Tester prüfen und den Empfang starten.

---

## Hinweise zu App-Passwörtern gängiger Anbieter

| Anbieter | Host | Port | Security | Hinweise zum App-Passwort |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | `993` | SSL/TLS | Bestätigung in zwei Schritten aktivieren und in der Google-Kontosicherheit ein App-Passwort erstellen |
| **Outlook / 365** | `outlook.office365.com` | `993` | SSL/TLS | IMAP aktivieren; bei aktivem MFA ein App-Passwort nutzen (Organisationskonten benötigen ggf. Admin-Freigabe) |
| **iCloud Mail** | `imap.mail.me.com` | `993` | SSL/TLS | In den Apple-ID-Sicherheitseinstellungen ein anwendungsspezifisches Passwort erzeugen |
| **QQ Mail** | `imap.qq.com` | `993` | SSL/TLS | Unter Einstellungen → Konto IMAP/SMTP aktivieren und den 16-stelligen Autorisierungscode nutzen (`RFC 2971 ID` automatisch) |
| **NetEase 163 / 126** | `imap.163.com` / `imap.126.com` | `993` | SSL/TLS | IMAP/SMTP aktivieren und Client-Autorisierungscode nutzen (automatischer `ID`-Handshake verhindert `Unsafe Login`) |
| **Alibaba Enterprise Mail** | `imap.qiye.aliyun.com` | `993` | SSL/TLS | Unter Kontosicherheit ein Drittanbieter-Client-Passwort erstellen (automatisch per `MX` erkannt) |
| **Tencent Enterprise Mail** | `imap.exmail.qq.com` | `993` | SSL/TLS | In den Postfach-Sicherheitseinstellungen ein dediziertes Client-Passwort erzeugen |
| **Feishu / Lark Mail** | `imap.feishu.cn` | `993` | SSL/TLS | Drittanbieter-Anmeldung in den Feishu-Einstellungen aktivieren und ein Client-Passwort erstellen |
| **NetEase Enterprise Mail** | `imap.qiye.163.com` | `993` | SSL/TLS | IMAP in den Client-Einstellungen aktivieren und das erzeugte Client-Passwort verwenden |
| **Custom IMAP** | Beliebige Domain | `993` / `143` | TLS / STARTTLS | Erweiterte Verbindungsparameter ausklappen, um jeden standardkonformen `RFC 3501`-Server zu nutzen |

---

## Installation & lokale Entwicklung

### Installation über GitHub (Orca CLI)

```bash
orca plugin install dengsixue-stack/mail-trigger
```

### Lokale Prüfung & Tests

```bash
# 1. Manifest und Asset-Limits prüfen
orca plugin validate . --json

# 2. Unit-, Mock-IMAP-Server-, Worker- und UI-Panel-Tests ausführen
orca plugin test .

# 3. Deklarative UI-Szenarien rendern und prüfen
orca plugin check . --json

# 4. Dateianzahl, Paketgröße und angeforderte Berechtigungen inspizieren
orca plugin inspect . --json

# 5. Berechtigungen prüfen und lokal laden
orca plugin dev load .
```

---

## Lizenz

[MIT](../LICENSE)
