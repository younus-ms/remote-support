'use strict';
/*
 * ws.js - Minimal RFC 6455 WebSocket server implementation.
 *
 * RemoteSupport ships with zero npm dependencies, so the relay implements the
 * small part of the WebSocket protocol it actually needs: the opening
 * handshake, text and binary frames, ping/pong, and close. Fragmented client
 * frames are reassembled. No extensions are negotiated.
 */

const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024; // 8 MB: file chunks are 256 KB base64

const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

class WebSocketConnection extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.ip = normalizeIp(req.socket.remoteAddress);
    this.remoteAddress = this.ip;
    this.closed = false;
    this.buffered = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOp = 0;
    this.fragmentBytes = 0;
    this.lastPongAt = Date.now();

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._onClose('socket-close'));
    socket.on('error', (err) => {
      // An unhandled 'error' event would take the whole relay down, so only
      // emit when someone is listening.
      if (this.listenerCount('error') > 0) this.emit('error', err);
      this._onClose('socket-error');
    });
  }

  _onData(chunk) {
    this.buffered = this.buffered.length ? Buffer.concat([this.buffered, chunk]) : chunk;
    while (!this.closed) {
      const frame = this._readFrame();
      if (!frame) return;
      this._handleFrame(frame);
    }
  }

  _readFrame() {
    const buf = this.buffered;
    if (buf.length < 2) return null;
    const b0 = buf[0];
    const b1 = buf[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;

    if (len === 126) {
      if (buf.length < offset + 2) return null;
      len = buf.readUInt16BE(offset);
      offset += 2;
    } else if (len === 127) {
      if (buf.length < offset + 8) return null;
      const big = buf.readBigUInt64BE(offset);
      if (big > BigInt(MAX_MESSAGE_BYTES)) {
        this.close(1009, 'message too large');
        return null;
      }
      len = Number(big);
      offset += 8;
    }
    if (len > MAX_MESSAGE_BYTES) {
      this.close(1009, 'message too large');
      return null;
    }
    // Every client-to-server frame must be masked (RFC 6455 section 5.1).
    if (!masked) {
      this.close(1002, 'unmasked frame');
      return null;
    }
    if (buf.length < offset + 4 + len) return null;
    const mask = buf.slice(offset, offset + 4);
    offset += 4;
    const payload = Buffer.allocUnsafe(len);
    for (let i = 0; i < len; i += 1) payload[i] = buf[offset + i] ^ mask[i & 3];
    this.buffered = buf.slice(offset + len);
    return { fin, opcode, payload };
  }

  _handleFrame(frame) {
    const { fin, opcode, payload } = frame;

    if (opcode === OP_CLOSE) {
      this.close(1000, '');
      return;
    }
    if (opcode === OP_PING) {
      this._sendFrame(OP_PONG, payload);
      return;
    }
    if (opcode === OP_PONG) {
      this.lastPongAt = Date.now();
      return;
    }

    if (opcode === OP_CONT) {
      this.fragments.push(payload);
      this.fragmentBytes += payload.length;
      if (this.fragmentBytes > MAX_MESSAGE_BYTES) {
        this.close(1009, 'message too large');
        return;
      }
      if (fin) {
        const whole = Buffer.concat(this.fragments);
        const op = this.fragmentOp;
        this.fragments = [];
        this.fragmentBytes = 0;
        this.fragmentOp = 0;
        this._deliver(op, whole);
      }
      return;
    }

    if (!fin) {
      this.fragmentOp = opcode;
      this.fragments = [payload];
      this.fragmentBytes = payload.length;
      return;
    }
    this._deliver(opcode, payload);
  }

  _deliver(opcode, payload) {
    if (opcode === OP_TEXT) {
      this.emit('message', payload.toString('utf8'), false);
    } else if (opcode === OP_BINARY) {
      this.emit('message', payload, true);
    }
  }

  _sendFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return false;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | opcode;
    try {
      this.socket.write(Buffer.concat([header, payload]));
      return true;
    } catch (err) {
      if (this.listenerCount('error') > 0) this.emit('error', err);
      this._onClose('write-error');
      return false;
    }
  }

  send(text) {
    return this._sendFrame(OP_TEXT, Buffer.from(String(text), 'utf8'));
  }

  sendJSON(obj) {
    return this.send(JSON.stringify(obj));
  }

  sendBinary(buf) {
    return this._sendFrame(OP_BINARY, buf);
  }

  get bufferedAmount() {
    return this.socket.writableLength || 0;
  }

  ping() {
    this._sendFrame(OP_PING, Buffer.alloc(0));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const body = Buffer.allocUnsafe(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    this._sendFrame(OP_CLOSE, body);
    try {
      this.socket.end();
    } catch (_) {
      /* ignore */
    }
    this._onClose('closed');
  }

  _onClose(why) {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', why);
  }
}

function normalizeIp(addr) {
  if (!addr) return 'unknown';
  let a = String(addr);
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1') a = '127.0.0.1';
  return a;
}

/**
 * Attach a WebSocket endpoint to an http.Server.
 * `onConnection(conn, url)` is called for each accepted upgrade.
 */
function attach(httpServer, path, onConnection) {
  httpServer.on('upgrade', (req, socket) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (_) {
      socket.destroy();
      return;
    }
    if (url.pathname !== path) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    const version = req.headers['sec-websocket-version'];
    if (!key || version !== '13') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
    );
    const conn = new WebSocketConnection(socket, req);
    onConnection(conn, url);
  });
}

module.exports = { attach, WebSocketConnection, normalizeIp };
