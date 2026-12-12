# RemoteSupport protocol (v1)

Transport: one WebSocket at `ws://<host>:4100/ws`. Control messages are JSON text
frames; screen frames are binary frames. Every connection starts with
`{"t":"server:hello"}`.

## Screen frame (binary, client -> server -> technician)

```
offset  size  field
0       4     seq        uint32 big endian
4       2     width      uint16 big endian   (pixels of the scaled frame)
6       2     height     uint16 big endian
8       n     PNG bytes
```

Frames are dropped (not buffered) when the technician socket is more than 4 MB behind,
so a slow viewer never slows the client.

## Client -> server

| message | purpose |
|---|---|
| `client:hello {name, machine, os, version, caps:{view,control,clipboard,files}}` | open a session, get a code |
| `client:decision {requestId, approve, perms}` | answer a connection request |
| `client:clipboard {text}` | send clipboard text to the technician |
| `client:file-start {transferId, name, size}` / `client:file-chunk {transferId, seq, data}` / `client:file-end {transferId}` | push a file to the technician |
| `client:stats {fps, kbps}` | throughput, forwarded to the technician |
| `client:end {reason}` | end the session |
| `client:event {kind, detail}` | client-side note written to the log |

## Server -> client

| message | purpose |
|---|---|
| `client:welcome {sessionId, code, settings, serverTime}` | session created, show the code |
| `client:request {requestId, tech:{name,ip}, expiresIn, requested}` | someone wants to connect |
| `client:live {sessionId, tech, perms, startedAt, billing}` | approved, session live |
| `client:denied {reason}` | request denied or timed out |
| `client:input {evs:[...]}` | technician input to apply |
| `client:clipboard {text}` | clipboard text from the technician |
| `client:file-start/-chunk/-end` | file from the technician |
| `client:billing {minutes, billed, currency}` | metering tick |
| `client:warning {code}` | e.g. `low-balance` |
| `client:end {reason, by}` | session over |

## Technician -> server

| message | purpose |
|---|---|
| `tech:hello {token}` | authenticate the WebSocket with the bearer token from `/api/auth/login` |
| `tech:connect {code}` | ask to join a session by code |
| `tech:input {evs:[...]}` | input events (batched) |
| `tech:clipboard {dir:'to-client'|'to-tech', text}` | clipboard |
| `tech:file-start/-chunk/-end` | file to the client |
| `tech:end` | end the session |
| `tech:stats {fps, kbps}` | reported by the console |

## Server -> technician

`tech:auth`, `tech:waiting`, `tech:live`, `tech:denied`, `tech:error {code}`,
`tech:blocked {what, reason}`, `tech:billing`, `tech:warning`, `tech:stats`,
`tech:clipboard`, `tech:file-*`, `tech:ended {reason, invoice}`.

## Input events

```json
{"type":"mouse","action":"move|down|up|wheel","x":0.42,"y":0.31,"button":0,"delta":-120}
{"type":"key","action":"down|up","key":"a","code":"KeyA","ctrl":false,"alt":false,"shift":false,"meta":false}
{"type":"text","text":"مرحبا"}
```

`x`/`y` are normalised (0..1) over the client's whole virtual desktop, so the console
never needs to know the client's resolution. `text` types a whole string at once and is
the reliable way to send Arabic or any non-Latin text.

## HTTP API

| endpoint | auth | purpose |
|---|---|---|
| `POST /api/auth/login` | - | `{username,password}` -> `{token, account, settings}` |
| `POST /api/auth/logout` | token | revoke the token |
| `GET /api/me` | token | current account |
| `GET/POST /api/settings` | admin | read / update settings |
| `GET /api/sessions/live` | token | live sessions |
| `GET /api/sessions` | token | finished sessions |
| `GET/POST /api/accounts` | admin | list / create accounts |
| `POST /api/accounts/:id/balance` | admin | adjust balance |
| `POST /api/accounts/:id/password` | admin or self | change password |
| `GET /api/invoices` | token | invoices (own, or all for admin) |
| `POST /api/cards/import` | admin | import a signed batch |
| `POST /api/cards/redeem` | token | redeem a card |
| `GET /api/cards/stats`, `GET /api/cards/batches` | token/admin | card stats |
| `GET /api/logs`, `GET /api/logs/verify` | admin | query / verify the chain |
| `GET /api/logs/export.csv`, `GET /api/logs/export.jsonl` | admin | export |
| `GET /api/health` | - | liveness |
