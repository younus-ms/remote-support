# RemoteSupport: دعم فني عن بُعد / RemoteSupport

![screenshot](docs/screenshot.png)

---

## العربية

### ما هو المشروع

دعم فني عن بُعد: سيرفر وسيط (relay) بلغة Node، وعميل ويندوز مكتوب بـ C#، ولوحات ويب للفني والإدارة. السيرفر بيخدم اللوحات وبيوصّل الجلسة بين الطرفين على عنوان واحد يوصلهم الاتنين.

الصورة اللي فوق من التشغيل الفعلي للسيرفر: لوحة الإدارة على `http://127.0.0.1:4100`.

### اللي في المستودع

- `server/server.js`: السيرفر الوسيط واللوحات.
- `client-win/`: عميل ويندوز (C#) فيه التقاط الشاشة وحقن الإدخال واتصال الريلاي.
- `docs/PROTOCOL.md` و`docs/SECURITY.md`: البروتوكول وملاحظات الأمان.
- `docs/screenshots/`: صور من النسخة الحالية.
- `tools/cardgen-cli.js`: أدوات الكروت.

### التشغيل

```bash
node server/server.js --port 4100 --host 127.0.0.1
```

أول تشغيل بيطبع بيانات دخول الإدارة والفني ويحفظها في `data/FIRST-RUN-CREDENTIALS.txt`. غيّرها بعد أول دخول.

عميل ويندوز بيتفتح في Visual Studio أو بـ `dotnet build` من مجلد `client-win/`، ويحتاج ويندوز.

### اللي اتجرّب واللي ما اتجرّبش

اتجرّب هنا في 12 ديسمبر 2026 على Node 22.24 لينكس:

- تشغيل السيرفر على بورت 4100، وتوليد بيانات الدخول، وفتح لوحة الإدارة. الصورة فوق من الجلسة دي.

ما اتجرّبش:

- عميل ويندوز (C#) ما اتبناش ولا اتشغّل، مافيش ويندوز ولا .NET في بيئة التشغيل.
- مافيش جلسة دعم حقيقية بين جهازين، ولا مشاركة شاشة فعلية.
- ما اتجرّبش على شبكة حقيقية ولا عبر VPN.

### الملفات الجاهزة على Drive

https://drive.google.com/drive/folders/1YIaF7YydEbT2X5ljGxPdjhr4Erf7pmEt

- `RemoteSupport-v1.0-source.zip` نسخة كاملة بالمصادر

---

## English

### What this is

Remote technical support: a Node relay server, a Windows client written in C#, and web consoles for the technician and the admin. The server serves the consoles and puts both sides of a session on one address they can both reach.

The image above is a real run of the server: the admin console at `http://127.0.0.1:4100`.

### What is in the repository

- `server/server.js`: the relay server and the consoles.
- `client-win/`: the Windows client (C#) with screen capture, input injection and the relay connection.
- `docs/PROTOCOL.md` and `docs/SECURITY.md`: the protocol and security notes.
- `docs/screenshots/`: images from the current build.
- `tools/cardgen-cli.js`: card tooling.

### How to run

```bash
node server/server.js --port 4100 --host 127.0.0.1
```

The first start prints the admin and technician credentials and saves them to `data/FIRST-RUN-CREDENTIALS.txt`. Change them after the first sign-in.

The Windows client opens in Visual Studio or builds with `dotnet build` from `client-win/`, and needs Windows.

### What was tested and what was not

Tested here on December 12, 2026, on Node 22.24 on Linux:

- Ran the server on port 4100, generated the credentials, and opened the admin console. The image above is that session.

Not tested:

- The Windows client (C#) was not built or run. There is no Windows and no .NET in this environment.
- No real support session between two machines, and no real screen sharing.
- Not tested on a real network or over a VPN.

### Files on Drive

https://drive.google.com/drive/folders/1YIaF7YydEbT2X5ljGxPdjhr4Erf7pmEt

- `RemoteSupport-v1.0-source.zip`: the full build with sources
