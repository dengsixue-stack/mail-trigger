# Mail Trigger for Orca

[English](../README.md) | [简体中文](README.zh-CN.md) | [繁體中文](README.zh-TW.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Deutsch](README.de.md) | [Français](README.fr.md) | **Español**

![Mail Trigger](../assets/cover.png)

Convierte automáticamente correos `IMAP` coincidentes y deduplicados en espacios de trabajo aislados de Orca y tareas para Coding Agents — funciona con **cualquier buzón IMAP**, cero dependencias npm, interfaz nativa de Orca y aislamiento de credenciales en el llavero del sistema (`secrets:own`).

---

## Características principales

- **Configuración sin fricción y detección automática por DNS**: solo introduce tu correo y contraseña de aplicación — los buzones personales se reconocen al instante y los dominios corporativos se detectan mediante `RFC 6186 SRV` y `DNS MX` (Alibaba Enterprise Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Google Workspace, Microsoft 365, etc.) con botón directo de **Probar, guardar y activar**.
- **8 idiomas de interfaz + detección automática del host**: compatible con **简体中文 / 繁體中文 / English / 日本語 / 한국어 / Deutsch / Français / Español**, sigue automáticamente el idioma de Orca y permite cambiarlo desde la barra superior o en Configuración de buzón, incluyendo diagnósticos Dry-Run y mensajes de error `IMAP`.
- **Compatible con cualquier proveedor IMAP**: ajustes integrados para Gmail, Outlook / Microsoft 365, iCloud Mail, QQ Mail, NetEase 163 / 126, Alibaba Enterprise Mail / Aliyun Mail, Tencent Enterprise Mail, Feishu / Lark Mail, NetEase Enterprise Mail, Fastmail, Zoho, Yahoo e `IMAP` personalizado.
- **RFC 3501 + IDLE + RFC 2971 ID**: cliente `IMAP` puro en TypeScript con preferencia por notificaciones push en tiempo real `IDLE` (retroceso exponencial y sondeo de respaldo), envío automático del comando `ID` para evitar bloqueos `Unsafe Login` en 163/126/QQ, y lectura estricta con `EXAMINE` y `BODY.PEEK[]` sin alterar el estado no leído.
- **Decodificación completa CJK / MIME y adjuntos**: análisis nativo de `RFC 2047`, `RFC 2231`, `UTF-8`, `GB18030 / GBK / GB2312`, `Big5`, `base64`, `quoted-printable` y respaldo de HTML a texto; guarda adjuntos saneados en disco temporal y los enlaza en el prompt.
- **Aislamiento y enrutamiento multibuzón**: conecta múltiples buzones `IMAP` personales y de trabajo a la vez; cada uno mantiene su propio bucle `IDLE`, cursor `UID`, límite de concurrencia y secreto aislado en el llavero (`imap.password.<id>`).
- **Reglas de enrutamiento multiproyecto**: se aplica la primera regla activa coincidente. Vincula cada repositorio de Orca a su buzón de origen, lista de remitentes permitidos, palabras clave en asunto/cuerpo, regex de deduplicación, rama base, Agent y plantilla de prompt personalizada, con probador **Dry-Run** integrado.
- **Deduplicación y control de concurrencia**: omite el historial previo al activarse por primera vez, deduplica mediante grupos de captura regex (p. ej. `ISSUE-(\d+)`), `Message-ID` y espacios existentes, y limita las ejecuciones simultáneas.
- **Seguridad por defecto**:
  - Las contraseñas se guardan únicamente en el llavero del sistema operativo (`secrets:own`), nunca en texto plano en `orca.storage`.
  - Cada regla exige una **lista de remitentes permitidos** (dirección completa o `@domain`).
  - El contenido externo de los correos se aísla dentro de delimitadores `<untrusted_email_data>` antes de llegar al agente.
  - Las reglas nuevas usan `plan-first` por defecto (investigan y proponen un plan antes de editar código).

---

## Prompt de configuración con IA en 1 paso

Copia y pega este prompt en tu agente de programación (**Orca Agent / Claude Code / Codex / Antigravity / Cursor**) para instalar y configurar **Mail Trigger** paso a paso:

```text
Ayúdame a instalar y configurar el plugin de Orca Mail Trigger (dengsixue-stack/mail-trigger):

1. Comprobar e instalar: Ejecuta `orca plugin list --json` y, si no está instalado, `orca plugin install dengsixue-stack/mail-trigger --json`. Si devuelve `approval_required`, muéstrame el editor y los permisos solicitados y pide mi confirmación antes de usar `--approve <fingerprint>`.
2. Revisar proyectos y red: Lista mis repositorios con `orca project list --json` y comprueba si Gmail/Outlook requiere un proxy local SOCKS5/HTTP.
3. Abrir y guiar: Ejecuta `orca plugin open <pluginKey>`. Pregúntame qué cuentas quiero conectar (soporta multibuzón), indícame dónde generar la contraseña de aplicación (nunca guardes contraseñas en archivos de texto plano), recuérdame usar «Detectar» en ajustes avanzados si hay proxy y ayúdame a crear la primera regla (lista de remitentes permitidos, proyecto destino y modo `plan-first`).
4. Verificar: Tras activar la conexión, revisa `orca plugin logs <pluginKey>` y `orca plugin list --json`.
```

---

## Inicio rápido en 3 pasos

1. **Instala el plugin**: `orca plugin install dengsixue-stack/mail-trigger`
2. **Conecta tu buzón**: abre el panel **Mail Trigger**, introduce tu correo y contraseña de aplicación, y pulsa **Probar, guardar y activar**.
3. **Crea una regla de enrutamiento**: entra en la pestaña **Reglas**, vincula un proyecto de Orca y los remitentes permitidos, verifica con el probador **Dry-Run** e inicia la escucha.

---

## Contraseñas de aplicación según proveedor

| Proveedor | Host | Port | Security | Cómo obtener la contraseña de aplicación |
| :--- | :--- | :--- | :--- | :--- |
| **Gmail** | `imap.gmail.com` | `993` | SSL/TLS | Activa la verificación en dos pasos y crea una contraseña de aplicación en la seguridad de tu cuenta Google |
| **Outlook / 365** | `outlook.office365.com` | `993` | SSL/TLS | Habilita el acceso IMAP; si usas MFA genera una contraseña de aplicación (sujeto a políticas de tu organización) |
| **iCloud Mail** | `imap.mail.me.com` | `993` | SSL/TLS | Genera una contraseña específica de app en la seguridad de tu Apple ID |
| **QQ Mail** | `imap.qq.com` | `993` | SSL/TLS | Activa IMAP/SMTP en Ajustes → Cuenta y usa el código de autorización de 16 caracteres (`RFC 2971 ID` automático) |
| **NetEase 163 / 126** | `imap.163.com` / `imap.126.com` | `993` | SSL/TLS | Activa IMAP/SMTP y usa el código de autorización de cliente (el comando `ID` automático evita `Unsafe Login`) |
| **Alibaba Enterprise Mail** | `imap.qiye.aliyun.com` | `993` | SSL/TLS | Crea una contraseña de seguridad para clientes de terceros en Cuenta y seguridad (detección automática por `MX`) |
| **Tencent Enterprise Mail** | `imap.exmail.qq.com` | `993` | SSL/TLS | Genera una contraseña exclusiva de cliente en los ajustes de seguridad del buzón |
| **Feishu / Lark Mail** | `imap.feishu.cn` | `993` | SSL/TLS | Habilita el acceso de clientes de terceros en los ajustes de Feishu Mail y genera una contraseña dedicada |
| **NetEase Enterprise Mail** | `imap.qiye.163.com` | `993` | SSL/TLS | Activa IMAP en la configuración de cliente y autentica con la contraseña generada |
| **IMAP personalizado** | Cualquier dominio | `993` / `143` | TLS / STARTTLS | Despliega los parámetros avanzados de conexión para usar cualquier servidor `RFC 3501` estándar |

---

## Instalación y desarrollo local

### Instalar desde GitHub (Orca CLI)

```bash
orca plugin install dengsixue-stack/mail-trigger
```

### Validación y pruebas locales

```bash
# 1. Validar el manifiesto y los límites de recursos
orca plugin validate . --json

# 2. Ejecutar pruebas unitarias, servidor IMAP simulado, worker y panel UI
orca plugin test .

# 3. Renderizar y verificar escenarios declarativos de interfaz
orca plugin check . --json

# 4. Inspeccionar número de archivos, tamaño y permisos solicitados
orca plugin inspect . --json

# 5. Revisar permisos y cargar localmente
orca plugin dev load .
```

---

## Licencia

[MIT](../LICENSE)
