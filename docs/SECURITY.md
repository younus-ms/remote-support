# RemoteSupport security model

## What protects the session

- **Session code**: 12 characters from a 32 symbol alphabet = 60 random bits, generated
  with `crypto.randomBytes`, displayed as `XXXX-XXXX-XXXX`. It exists only while the client
  program is running, is removed from the registry when the session ends, and a new code is
  issued every start. An earlier build used a 9-digit numeric code (guessable); this build
  does not.
- **Consent**: the technician never connects on its own. The client gets a request with the
  technician's name and IP and a 30 second timer; no answer means deny.
- **Server-side permissions**: `control`, `clipboard` and `files` are checked in
  `sessions.js` before anything is relayed. Turning a checkbox off in the UI is not the
  protection; the server refusing the message is. `tests/e2e.js` asserts this.
- **End at any time**: the client's End button ends the session, and a client disconnect
  ends it too. A session with no input and no frames for `sessionIdleTimeoutSec` is ended by
  the server.
- **Attempt throttling**: wrong codes are counted per IP; after `maxCodeAttempts` the IP is
  blocked for `codeBlockMinutes`. Every rejection is logged with the IP.

## Accounts and tokens

- Passwords: scrypt (N=16384, r=8, p=1) with a per-account salt, compared with
  `crypto.timingSafeEqual`.
- Five failed sign-ins lock the account for 15 minutes; login is also rate limited per IP.
- Bearer tokens are random 32 bytes, kept in memory only (a restart invalidates all of
  them), with an idle timeout and an absolute timeout. The WebSocket authenticates with the
  same token in its first message, never in a URL.
- The first run writes random admin and technician passwords to
  `data/FIRST-RUN-CREDENTIALS.txt` (mode 0600) and prints them once.

## Cards

- Cards are minted by the separate generator, never by the server. A compromised server
  cannot create balance, only spend what was imported.
- Each card carries an HMAC-SHA256 signature over `code|value|currency|expiresAt` with the
  product key (`data/keys/remotesupport.key`, mode 0600). A tampered batch is rejected at
  import, card by card.
- The server stores only `sha256(code)`, so a stolen database cannot be turned into cards.
- A card can be redeemed once; the redemption is recorded with account and IP.

## Web and API

- CSP `default-src 'self'`, `frame-ancestors 'none'`, `X-Frame-Options: DENY`,
  `nosniff`, `Referrer-Policy: no-referrer`.
- No `eval`, no inline scripts, no third-party CDN.
- Request bodies are size limited and parsed defensively; file names received from the
  technician are stripped of path characters before being written.
- The static file server refuses paths outside `web/`.

## Logs

Every security-relevant event (sign-in, lockout, code rejection, request, approval, denial,
session start/end, billing, card import/redemption, settings change, log export) is written
to a hash-chained JSONL file: each line contains the hash of the previous line, so deleting
or editing history is detectable with "Verify log integrity" in the admin console.

## Known limits

- Traffic is plain `ws://` / `http://`. For use across the internet put the server behind a
  TLS terminator (Caddy, nginx) and use `wss://`, or run it inside a VPN. Not configured or
  tested here.
- There is no screen watermark or session recording, and no 2FA for accounts.
- The Windows client is unsigned, so Windows SmartScreen warns on first run.
- The Windows client has not been run on a Windows machine yet; see README section 2.
- `--host 0.0.0.0` is the default so clients on the LAN can reach the relay. On a machine
  exposed to the internet, bind to a private interface or firewall the port.
