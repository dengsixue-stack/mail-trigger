# Mail Trigger for Orca

[English](../README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Deutsch](README.de.md) | **Français** | [Español](README.es.md)

![Mail Trigger](../assets/cover.png)

Transformez automatiquement les e-mails `IMAP` correspondants en espaces de travail Orca isolés et en tâches pour Coding Agents, après déduplication — compatible avec **n'importe quelle boîte IMAP**, zéro dépendance npm, interface native Orca et isolation des secrets dans le trousseau du système (`secrets:own`).

---

## Fonctionnalités clés

- **Configuration simplifiée et détection DNS automatique** : saisissez simplement votre adresse e-mail et votre mot de passe d'application — les fournisseurs grand public sont reconnus instantanément, et les domaines d'entreprise sont identifiés automatiquement via les enregistrements `RFC 6186 SRV` et `DNS MX` (Alibaba Enterprise Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Google Workspace, Microsoft 365, etc.) avec action en un clic **Tester, enregistrer et activer**.
- **8 langues d'interface + suivi automatique de l'hôte** : prend en charge **简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español**, suit automatiquement la langue d'Orca et permet de basculer depuis l'en-tête ou les paramètres — diagnostics Dry-Run et erreurs `IMAP` compris.
- **Compatible avec tout serveur IMAP** : préréglages intégrés pour Gmail, Outlook / Microsoft 365, iCloud Mail, QQ Mail, NetEase 163 / 126, Alibaba Enterprise Mail / Aliyun Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Fastmail, Zoho, Yahoo et `IMAP` personnalisé.
- **RFC 3501 + IDLE + RFC 2971 ID** : client `IMAP` pur TypeScript privilégiant le push temps réel `IDLE` (avec backoff exponentiel et repli sur interrogation périodique), envoi automatique de la poignée de main `ID` pour éviter les erreurs `Unsafe Login` sur 163/126/QQ, et lecture stricte via `EXAMINE` + `BODY.PEEK[]` sans modifier le statut non lu.
- **Décodage complet CJK / MIME et pièces jointes** : prise en charge native de `RFC 2047`, `RFC 2231`, `UTF-8`, `GB18030 / GBK / GB2312`, `Big5`, `base64`, `quoted-printable` et repli HTML vers texte ; les pièces jointes nettoyées sont enregistrées sur disque temporaire et transmises au prompt.
- **Isolation et routage multi-boîtes** : connectez simultanément plusieurs boîtes `IMAP` professionnelles et personnelles — chaque boîte dispose de sa propre boucle `IDLE`, son curseur `UID`, sa limite de concurrence et sa clé de trousseau isolée (`imap.password.<id>`).
- **Règles de routage multi-projets** : la première règle active correspondante s'applique. Associez chaque dépôt Orca à sa boîte source, liste blanche d'expéditeurs, mots-clés objet/corps, regex de déduplication, branche de base, Agent et modèle de prompt personnalisé, avec test **Dry-Run** intégré.
- **Déduplication et contrôle de concurrence** : ignore l'historique existant lors de la première activation, déduplique par groupe de capture regex (ex. `ISSUE-(\d+)`), `Message-ID` et espaces existants, tout en limitant les exécutions simultanées.
- **Sécurité par défaut** :
  - Les mots de passe sont stockés uniquement dans le trousseau système (`secrets:own`), jamais en clair dans `orca.storage`.
  - Chaque règle impose une **liste blanche d'expéditeurs** (adresse exacte ou `@domain`).
  - Le contenu externe des e-mails est encapsulé dans des balises `<untrusted_email_data>` avant d'être transmis aux agents.
  - Les nouvelles règles utilisent `plan-first` par défaut (analyse et proposition d'un plan avant toute modification).

---

## Prompt d'installation et configuration par IA

Copiez-collez ce prompt dans votre agent de code (**Orca Agent / Claude Code / Codex / Antigravity / Cursor**) pour installer et configurer **Mail Trigger** étape par étape :

```text
Aide-moi à installer et configurer le plugin Orca Mail Trigger (dengsixue-stack/mail-trigger) :

1. Vérifier et installer : Exécute `orca plugin list --json`, puis si besoin `orca plugin install dengsixue-stack/mail-trigger --json`. Si `approval_required` est renvoyé, résume l'éditeur et les permissions demandées et demande ma confirmation avant de relancer avec `--approve <fingerprint>`.
2. Inspecter projets et réseau : Liste mes dépôts avec `orca project list --json` et vérifie si un proxy local SOCKS5/HTTP est requis (ex. Gmail/Outlook).
3. Ouvrir et guider : Lance `orca plugin open <pluginKey>`. Demande-moi mes adresses e-mail (multi-boîtes supporté), indique où générer le mot de passe d'application (sans jamais écrire de mot de passe en clair dans un fichier), rappelle le bouton « Détecter » pour le proxy si besoin, puis aide-moi à créer la première règle (liste blanche, projet cible, mode `plan-first`).
4. Vérifier : Contrôle `orca plugin logs <pluginKey>` et `orca plugin list --json` une fois activé.
```

---

## Démarrage rapide en 3 étapes

1. **Installer l'extension** : `orca plugin install dengsixue-stack/mail-trigger`
2. **Connecter votre boîte mail** : ouvrez le panneau **Mail Trigger**, saisissez votre e-mail et mot de passe d'application, puis cliquez sur **Tester, enregistrer et activer**.
3. **Configurer une règle** : dans l'onglet **Règles**, liez un projet Orca cible et une liste d'expéditeurs autorisés, validez avec le testeur **Dry-Run**, puis démarrez l'écoute.

---

## Mots de passe d'application par fournisseur

| Fournisseur | Host | Port | Security | Notes sur le mot de passe d'application |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | `993` | SSL/TLS | Activez la validation en deux étapes et créez un mot de passe d'application dans votre compte Google |
| **Outlook / 365** | `outlook.office365.com` | `993` | SSL/TLS | Activez l'accès IMAP ; générez un mot de passe d'application si MFA est actif (sous réserve des règles de l'organisation) |
| **iCloud Mail** | `imap.mail.me.com` | `993` | SSL/TLS | Générez un mot de passe pour application dans les réglages de sécurité de votre identifiant Apple |
| **QQ Mail** | `imap.qq.com` | `993` | SSL/TLS | Activez IMAP/SMTP dans Paramètres → Compte et utilisez le code à 16 caractères (`RFC 2971 ID` envoyé automatiquement) |
| **NetEase 163 / 126** | `imap.163.com` / `imap.126.com` | `993` | SSL/TLS | Activez IMAP/SMTP et utilisez le code client dédié (la poignée de main `ID` évite `Unsafe Login`) |
| **Alibaba Enterprise Mail** | `imap.qiye.aliyun.com` | `993` | SSL/TLS | Créez un mot de passe client tiers dans Compte et sécurité (détecté automatiquement via DNS `MX`) |
| **Tencent Enterprise Mail** | `imap.exmail.qq.com` | `993` | SSL/TLS | Générez un mot de passe client dédié dans les paramètres de sécurité de la messagerie |
| **Feishu / Lark Mail** | `imap.feishu.cn` | `993` | SSL/TLS | Activez la connexion client tiers dans Feishu Mail et générez un mot de passe dédié |
| **NetEase Enterprise Mail** | `imap.qiye.163.com` | `993` | SSL/TLS | Activez IMAP dans les paramètres client et utilisez le mot de passe client généré |
| **IMAP personnalisé** | Tout domaine | `993` / `143` | TLS / STARTTLS | Dépliez les paramètres avancés pour configurer tout serveur `RFC 3501` standard |

---

## Installation et développement local

### Installer depuis GitHub (Orca CLI)

```bash
orca plugin install dengsixue-stack/mail-trigger
```

### Vérification et tests en local

```bash
# 1. Valider le manifeste et les ressources
orca plugin validate . --json

# 2. Exécuter les tests unitaires, serveur IMAP simulé, worker et panneau UI
orca plugin test .

# 3. Vérifier le rendu des scénarios déclaratifs de l'interface
orca plugin check . --json

# 4. Inspecter la taille du paquet et les capacités demandées
orca plugin inspect . --json

# 5. Examiner les autorisations et charger localement
orca plugin dev load .
```

---

## Licence

[MIT](../LICENSE)
