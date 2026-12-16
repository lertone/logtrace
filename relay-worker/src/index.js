/**
 * Log Trace 公共中继（Cloudflare Worker + Durable Object）。
 *
 * 桌面端：主动连出 WebSocket，挂在房间里等请求。
 * 手机端：把中继地址当作普通 companion 地址用，HTTPS 请求到这里后由 Worker
 *         转成信封推给桌面端，再等桌面端把响应送回来。
 *
 * 请求体和响应体在客户端之间已经是端到端加密（HKDF + AES-GCM + HMAC 签名），
 * 中继只看到密文、路径和方法，既解不开也改不了；Worker 不落盘、不记日志内容。
 */

const ROUTE = /^\/v1\/room\/([A-Za-z0-9_-]{4,64})\/([A-Za-z0-9_-]{8,80})(\/.*)?$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = url.pathname.match(ROUTE);
    if (!match) {
      if (url.pathname === '/' || url.pathname === '/health') {
        return json({ ok: true, service: 'logtrace-relay' });
      }
      return json({ error: 'not found' }, 404);
    }
    const [, room, token, rest = '/'] = match;
    const id = env.ROOMS.idFromName(room);
    const headers = new Headers(request.headers);
    headers.set('x-lt-relay-token', token);
    headers.set('x-lt-relay-path', rest || '/');
    return env.ROOMS.get(id).fetch(new Request(request, { headers }));
  },
};

export class Room {
  constructor(state) {
    this.state = state;
    this.socket = null;
    this.token = '';
    /** 等待桌面端响应的手机请求：id -> { resolve, timer } */
    this.waiting = new Map();
    /** 提前到达的响应：id -> payload */
    this.replies = new Map();
    this.touched = Date.now();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const token = request.headers.get('x-lt-relay-token') || '';
    const path = request.headers.get('x-lt-relay-path') || '/';
    this.touched = Date.now();

    if (!this.token) {
      this.token = token;
    } else if (token !== this.token) {
      return json({ error: '房间口令不匹配' }, 403);
    }

    if (path === '/socket') {
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
        return json({ error: '需要 WebSocket' }, 426);
      }
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.acceptSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors() });
    }

    if (!path.startsWith('/companion/')) {
      return json({ error: '只允许访问 companion 接口' }, 403);
    }
    if (!this.socket) {
      return json({ error: '电脑端未连接中继' }, 503);
    }

    const body = await request.arrayBuffer();
    const headers = {};
    for (const [key, value] of request.headers.entries()) {
      const lower = key.toLowerCase();
      if (lower.startsWith('x-lt-')) headers[lower] = value;
    }
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const envelope = {
      id,
      method: request.method,
      path,
      headers,
      body: toBase64(new Uint8Array(body)),
    };
    try {
      this.socket.send(JSON.stringify(envelope));
    } catch {
      return json({ error: '电脑端连接已断开' }, 503);
    }

    const reply = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve(null);
      }, 25_000);
      this.waiting.set(id, { resolve, timer });
    });
    if (!reply) {
      return json({ error: '电脑端没有在 25 秒内响应' }, 504);
    }
    const payload = fromBase64(reply.body || '');
    const responseHeaders = new Headers(reply.headers || {});
    for (const [key, value] of Object.entries(cors())) responseHeaders.set(key, value);
    return new Response(payload, { status: reply.status || 200, headers: responseHeaders });
  }

  acceptSocket(server) {
    server.accept();
    if (this.socket) {
      try {
        this.socket.close(1000, 'replaced');
      } catch {
        // 旧连接已经死掉时忽略。
      }
    }
    this.socket = server;
    server.addEventListener('message', (event) => {
      this.touched = Date.now();
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!payload || !payload.id) return;
      const waiter = this.waiting.get(payload.id);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.waiting.delete(payload.id);
        waiter.resolve(payload);
        return;
      }
      this.replies.set(payload.id, payload);
      if (this.replies.size > 64) {
        const oldest = this.replies.keys().next().value;
        this.replies.delete(oldest);
      }
    });
    const drop = () => {
      if (this.socket === server) this.socket = null;
    };
    server.addEventListener('close', drop);
    server.addEventListener('error', drop);
  }
}

function cors() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'access-control-allow-headers': '*',
    'cache-control': 'no-store',
  };
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...cors() },
  });
}

function toBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
