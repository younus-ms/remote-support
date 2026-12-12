# RemoteSupport

A TeamViewer-style remote support tool: the client machine shows a session code, the
technician enters it, the client approves, and the technician sees and controls the
screen, with clipboard, file transfer, billing, recharge cards and exportable logs.
Bilingual Arabic/English with a configurable default language. Zero npm dependencies
on the server; the Windows client is a single self-contained exe.

## Run the demo (2 minutes, any OS)

Requires Node.js 18+.

```
node server/server.js
```

Open two browser windows:

1. `http://localhost:4100/demo-client.html` — the client machine (a simulated desktop) shows a session code.
2. `http://localhost:4100/tech` — technician console; sign in with the `tech1` account printed at first run, type the code, press Connect.
3. Approve on the client window. The technician now sees the desktop and can move the mouse, click, type, send text, share the clipboard and push a file.

Admin console: `http://localhost:4100/admin` (account `admin`, password printed at first run).

## Windows client

`dist/win-x64/RemoteSupport.exe` (self-contained, no .NET install needed). Screen capture,
mouse and keyboard injection through `user32.dll`, approval dialog with a 30 second timeout,
big red End button, permissions checkboxes, local JSONL log.

Rebuild: `cd client-win && dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o ..\dist\win-x64`

## What is tested, what is not

Tested end to end in a real browser (`node tests/e2e.js`, 33 checks, all passing): the relay,
session codes and lockout, approval flow, frame streaming, mouse/keyboard/text relay,
clipboard both ways, file transfer, permission gating, billing, invoices, card import and
redemption, log chain verification, CSV/JSONL export, admin console.

Not tested: the Windows exe has never been run on a Windows machine. It builds cleanly
into a single win-x64 executable, but real screen capture and real input injection are
unverified because the build machine was Linux. No audio streaming. No public-internet
deployment (localhost / LAN only; put it behind a VPN or TLS for internet use).

See `README.md` (Arabic) for the full guide, `docs/PROTOCOL.md` and `docs/SECURITY.md`.
