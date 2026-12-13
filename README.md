<div dir="rtl">

# RemoteSupport — دعم فني عن بُعد

</div>

# RemoteSupport

> **سيرفر وسيط وعميل ويندوز ولوحات ويب لجلسات دعم فني.**
>
> A relay server, a Windows client and web consoles for remote support sessions.

<div dir="rtl">

## عن المشروع

منظومة دعم فني عن بُعد: سيرفر وسيط بـNode، عميل ويندوز بـC#، ولوحات ويب للفني والإدارة وشاشة تحاكي جهاز العميل للتجربة. العميل بيعرض كود جلسة، الفني بيدخله، والاتصال بيتم على عنوان واحد يوصل الطرفين. موجّه لشركات الدعم الفني الصغيرة والفرق اللي بتدعم أجهزة عملاء على الشبكة.

</div>

## About

A remote support stack: a Node relay server, a C# Windows client, web consoles for technicians and admins, and a simulated client desktop for testing. The client shows a session code, the technician enters it, and the session runs over one address both sides can reach. Built for small support shops and teams that troubleshoot customer machines.

<div dir="rtl">

## لقطات من التطبيق

</div>

<table>
<tr><td align="center"><img src="docs/screenshots/01-login.png" width="440" alt="Technician sign-in"><br><sub>دخول الفني · Technician sign-in</sub></td><td align="center"><img src="docs/screenshots/02-tech-console.png" width="440" alt="Technician console"><br><sub>لوحة الفني · Technician console</sub></td></tr>
<tr><td align="center"><img src="docs/screenshots/03-admin.png" width="440" alt="Admin console"><br><sub>لوحة الإدارة · Admin console</sub></td><td align="center"><img src="docs/screenshots/04-demo-client.png" width="440" alt="Simulated client desktop"><br><sub>جهاز العميل المحاكى · Simulated client desktop</sub></td></tr>
<tr><td align="center"><img src="docs/screenshots/05-mobile.png" width="440" alt="Mobile view"><br><sub>على الموبايل · Mobile view</sub></td><td></td></tr>
</table>

<div dir="rtl">

## المزايا

- جلسات بكود من العميل للفني
- لوحة فني ولوحة إدارة منفصلتين
- شاشة عميل محاكاة للتجربة على أي جهاز
- إدارة فنيين وكلمات مرور من لوحة الإدارة
- سجلات جلسات
- يعمل على الشبكة المحلية أو عنوان عام

</div>

## Features

- Session codes from client to technician
- Separate technician and admin consoles
- A simulated client desktop so you can demo on any device
- Technician and password management from the admin console
- Session logs
- Runs on a LAN or a public address

<div dir="rtl">

## التشغيل

</div>

```bash
node server/server.js --port 4100
# technician: http://localhost:4100/tech
# admin:      http://localhost:4100/admin
```

<div dir="rtl">

بيانات الدخول الأولى بتتكتب في `data/FIRST-RUN-CREDENTIALS.txt`؛ غيّرها بعد أول دخول.

</div>

First-run credentials are written to `data/FIRST-RUN-CREDENTIALS.txt`; change them after signing in.

## Tech stack

Node.js server, C# Windows client, HTML/CSS/JavaScript consoles

---

<div dir="rtl">

الملفات التنفيذية الجاهزة (APK / HTML مبني / ZIP) تُطلب من صاحب المشروع.

</div>
