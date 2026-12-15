# Mail Trigger for Orca

[English](../README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | **한국어** | [Deutsch](README.de.md) | [Français](README.fr.md) | [Español](README.es.md)

![Mail Trigger](../assets/cover.png)

모든 `IMAP` 메일함에서 조건에 맞는 이메일을 자동으로 중복 제거한 뒤 격리된 Orca 워크스페이스와 Coding Agent 작업으로 라우팅합니다 — **외부 npm 의존성 제로, 네이티브 Orca UI, OS 키체인(`secrets:own`) 기반 자격 증명 격리**.

---

## 주요 기능

- **간편한 메일 설정 및 DNS 자동 탐색**: 이메일 주소와 앱 비밀번호만 입력하면 일반 개인 메일은 즉시 매칭되며, 기업용 커스텀 도메인도 `RFC 6186 SRV` 및 `DNS MX` 레코드를 통해 Alibaba Enterprise Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Google Workspace, Microsoft 365 등을 자동 식별하여 원클릭으로 **연결 확인 및 저장·활성화**합니다.
- **8개 UI 언어 + 호스트 언어 자동 감지**: **简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español** 을 지원하며, Orca 호스트 언어 설정을 자동으로 따르고 상단 헤더나 '메일함 및 설정'에서 언제든 전환할 수 있습니다. 규칙 Dry-Run 진단 사유와 `IMAP` 오류 안내도 각 언어로 현지화됩니다.
- **모든 IMAP 제공자 호환**: Gmail, Outlook / Microsoft 365, iCloud Mail, QQ 메일, NetEase 163 / 126, Alibaba Enterprise Mail / Aliyun Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Fastmail, Zoho, Yahoo 및 사용자 지정 `IMAP` 기본 지원.
- **RFC 3501 + IDLE + RFC 2971 ID**: 순수 TypeScript `IMAP` 클라이언트를 내장해 `IDLE` 실시간 푸시(지수 백오프 재연결 및 폴링 폴백 포함)를 우선 사용하며, 163/126/QQ의 `Unsafe Login` 방지를 위한 `RFC 2971 ID` 핸드셰이크를 자동 전송합니다. 또한 읽기 전용 `EXAMINE` 및 `BODY.PEEK[]`만 사용하여 메일의 읽음 상태를 변경하지 않습니다.
- **완벽한 다국어 인코딩(CJK) 및 MIME 첨부파일 파싱**: `RFC 2047`, `RFC 2231`, `UTF-8`, `GB18030 / GBK / GB2312`, `Big5`, `base64`, `quoted-printable` 및 HTML 폴백 본문을 네이티브 디코딩하며, 경로 검증을 거친 첨부파일을 임시 폴더에 저장하고 프롬프트에 연결합니다.
- **다중 메일함 독립 수신 및 라우팅**: 회사·개인용 여러 `IMAP` 메일함을 동시에 연결할 수 있으며, 각 메일함은 독립된 `IDLE` 루프, `UID` 커서, 동시 실행 상한 및 OS 키체인 키(`imap.password.<id>`)를 유지합니다.
- **다중 프로젝트 라우팅 규칙**: 순서대로 첫 번째 일치 규칙을 적용합니다. Orca 저장소별로 수신 메일함, 발신자 허용 목록, 제목/본문 키워드, 중복 제거 정규식, 기준 브랜치, Agent 및 사용자 지정 프롬프트 템플릿을 설정할 수 있으며 패널 내 **Dry-Run 테스트**를 제공합니다.
- **중복 제거 및 동시성 보호**: 최초 활성화 시 기존 누적 메일을 건너뛰며, 정규식 캡처 그룹(예: `ISSUE-(\d+)`), `Message-ID` 및 기존 워크스페이스 확인으로 중복 생성을 막고 최대 동시 실행 수를 제한합니다.
- **기본 보안 설계**:
  - 비밀번호는 오직 OS 키체인(`secrets:own`)에만 암호화 저장되며 평문 `orca.storage`에 남지 않습니다.
  - 모든 규칙에 **발신자 허용 목록**(전체 이메일 주소 또는 `@domain`) 설정이 필수입니다.
  - 외부 이메일 본문은 Coding Agent 프롬프트에 주입되기 전 `<untrusted_email_data>` 울타리로 격리됩니다.
  - 새 규칙은 기본적으로 `plan-first`(먼저 조사 및 계획 수립 후 승인 시 코드 수정) 모드로 동작합니다.

---

## AI 원클릭 설치·설정 프롬프트

아래 프롬프트를 AI 코딩 에이전트(**Orca Agent / Claude Code / Codex / Antigravity / Cursor**)에 붙여넣으면 설치부터 프록시 확인 및 규칙 설정까지 안내받을 수 있습니다:

```text
Orca용 Mail Trigger 플러그인(dengsixue-stack/mail-trigger)을 설치하고 설정해 주세요:

1. 확인 및 설치: `orca plugin list --json`으로 설치 여부를 확인하고, 없으면 `orca plugin install dengsixue-stack/mail-trigger --json`을 실행해 주세요. `approval_required`가 반환되면 게시자와 요청 권한을 먼저 설명하고 제 동의를 받은 뒤 `--approve <fingerprint>`로 완료해 주세요.
2. 프로젝트 및 네트워크 확인: `orca project list --json`으로 Orca 저장소 목록을 확인하고, 연결할 메일함(다중 메일함 지원)과 Gmail/Outlook용 로컬 프록시 필요 여부를 확인해 주세요.
3. 패널 열기 및 설정 안내: `orca plugin open <pluginKey>`로 Mail Trigger 패널을 열고 앱 비밀번호/인증 코드 발급 방법을 안내해 주세요(비밀번호는 평문 파일에 저장하지 말고 패널에만 입력). 프록시가 필요하면 고급 연결 설정의 '시스템 감지'를 안내하고, 발신자 허용 목록·대상 프로젝트·`plan-first` 모드로 첫 규칙 구성을 도와주세요.
4. 상태 검증: 연결 활성화 후 `orca plugin logs <pluginKey>`와 실행 상태를 점검해 주세요.
```

---

## 3단계 빠른 시작

1. **플러그인 설치**: `orca plugin install dengsixue-stack/mail-trigger`
2. **메일함 연결**: Orca에서 **Mail Trigger** 패널을 열고 이메일 주소와 앱 비밀번호(또는 인증 코드)를 입력한 뒤 **연결 확인 및 저장·활성화**를 클릭합니다.
3. **라우팅 규칙 추가**: **규칙** 탭에서 대상 Orca 프로젝트와 발신자 허용 목록을 연결하고 내장 **Dry-Run** 테스트로 검증한 후 실시간 수신을 시작합니다.

---

## 주요 이메일 앱 비밀번호 설정 안내

| 서비스 제공자 | Host | Port | Security | 앱 비밀번호 / 인증 코드 발급 방법 |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | `993` | SSL/TLS | 2단계 인증을 켠 뒤 Google 계정 보안 설정에서 '앱 비밀번호(App Password)' 생성 |
| **Outlook / 365** | `outlook.office365.com` | `993` | SSL/TLS | IMAP 액세스 활성화; MFA 사용 시 앱 비밀번호 생성(조직 계정은 관리자 허용 필요) |
| **iCloud Mail** | `imap.mail.me.com` | `993` | SSL/TLS | Apple ID 계정 보안에서 '앱 암호(App-Specific Password)' 생성 |
| **QQ 메일** | `imap.qq.com` | `993` | SSL/TLS | '설정 → 계정'에서 IMAP/SMTP 활성화 후 16자리 인증 코드 사용(`RFC 2971 ID` 자동 전송) |
| **NetEase 163 / 126** | `imap.163.com` / `imap.126.com` | `993` | SSL/TLS | IMAP/SMTP 활성화 후 클라이언트 인증 코드 사용(`ID` 핸드셰이크로 `Unsafe Login` 자동 방지) |
| **Alibaba Enterprise Mail** | `imap.qiye.aliyun.com` | `993` | SSL/TLS | 계정 보안 메뉴에서 서드파티 클라이언트 보안 비밀번호 생성(기업 도메인 `MX` 자동 인식) |
| **Tencent Enterprise Mail** | `imap.exmail.qq.com` | `993` | SSL/TLS | 메일함 보안 설정에서 클라이언트 전용 비밀번호 생성 |
| **Feishu / Lark Mail** | `imap.feishu.cn` | `993` | SSL/TLS | Feishu 메일 설정에서 서드파티 클라이언트 로그인을 켜고 전용 비밀번호 발급 |
| **NetEase Enterprise Mail** | `imap.qiye.163.com` | `993` | SSL/TLS | 클라이언트 설정에서 IMAP을 켜고 발급된 클라이언트 비밀번호 사용 |
| **사용자 지정 IMAP** | 모든 도메인 | `993` / `143` | TLS / STARTTLS | 고급 연결 설정을 펼쳐 표준 `RFC 3501` IMAP 서버 정보 직접 입력 |

---

## 설치 및 로컬 개발

### GitHub에서 설치 (Orca CLI)

```bash
orca plugin install dengsixue-stack/mail-trigger
```

### 로컬 검증 및 테스트

```bash
# 1. 매니페스트 및 에셋 규격 검증
orca plugin validate . --json

# 2. 단위 테스트, 모의 IMAP 서버, Worker 및 UI 패널 테스트 실행
orca plugin test .

# 3. 선언적 UI 시나리오 렌더링 검증
orca plugin check . --json

# 4. 패키지 파일 수, 용량 및 요청 권한 확인
orca plugin inspect . --json

# 5. 권한 승인 프롬프트 확인 후 로컬 로드
orca plugin dev load .
```

---

## 라이선스

[MIT](../LICENSE)
