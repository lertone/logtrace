import type {
  AgentRef,
  PersonaPoolView,
  SkillView,
  Snapshot,
} from './types';
import {
  b64uDecode,
  b64uEncode,
  decryptResponse,
  encryptRequest,
  newNonce,
  secretBytes,
  signRequest,
  utf8,
  utf8Decode,
} from './companion-crypto';

export interface PairPayload {
  v: number;
  urls: string[];
  deviceId: string;
  secret: string;
  name?: string;
  expiresAt?: number;
}

export function normalizeBaseUrl(raw: string): string {
  let value = (raw || '').trim();
  if (!value) throw new Error('请填写服务器地址');
  // The companion speaks plain HTTP by default. Forcing https made a bare
  // `192.168.x.x:8789` fail its TLS handshake before the user could fix it.
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  return value.replace(/\/+$/, '');
}

/** Never surface an HTML error page or a huge upstream body in the UI. */
function cleanError(raw: string): string {
  const text = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (text || '服务器返回了无法识别的错误').slice(0, 240);
}

/// New pairing payloads carry a per-device secret. Old `{token}` payloads are
/// intentionally rejected: the desktop no longer accepts a global token.
export function parsePairPayload(raw: string): PairPayload | null {
  const text = (raw || '').trim();
  if (!text) return null;
  try {
    const data = JSON.parse(text);
    if (!data || !data.deviceId || !data.secret) return null;
    const urls = Array.isArray(data.urls)
      ? data.urls
          .map((value: unknown) => {
            try {
              return normalizeBaseUrl(String(value));
            } catch {
              return '';
            }
          })
          .filter((value: string) => Boolean(value))
      : [];
    return {
      v: Number(data.v) || 2,
      urls,
      deviceId: String(data.deviceId),
      secret: String(data.secret),
      name: data.name ? String(data.name) : undefined,
      expiresAt: data.expiresAt ? Number(data.expiresAt) : undefined,
    };
  } catch {
    return null;
  }
}

/// Manual fallback: a pairing code is either the QR JSON or `deviceId#secret`.
export function parsePairCode(raw: string, fallbackUrl: string): PairPayload | null {
  const direct = parsePairPayload(raw);
  if (direct) {
    if (direct.urls.length === 0) direct.urls = [normalizeBaseUrl(fallbackUrl)];
    return direct;
  }
  const text = (raw || '').trim();
  const hash = text.indexOf('#');
  if (hash > 0 && hash < text.length - 1) {
    return {
      v: 2,
      urls: [normalizeBaseUrl(fallbackUrl)],
      deviceId: text.slice(0, hash).trim(),
      secret: text.slice(hash + 1).trim(),
    };
  }
  return null;
}

export class CompanionApi {
  baseUrl: string;
  readonly altUrls: string[];
  readonly deviceId: string;
  readonly secret: string;
  private readonly secretKey: Uint8Array;

  constructor(baseUrl: string, deviceId: string, secret: string, altUrls: string[] = []) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.altUrls = altUrls
      .map((value) => {
        try {
          return normalizeBaseUrl(value);
        } catch {
          return '';
        }
      })
      .filter((value) => Boolean(value) && value !== this.baseUrl);
    this.deviceId = deviceId.trim();
    this.secret = secret.trim();
    this.secretKey = secretBytes(this.secret);
  }

  private candidates(): string[] {
    return [this.baseUrl, ...this.altUrls].filter(
      (value, index, list) => Boolean(value) && list.indexOf(value) === index,
    );
  }

  private async request<T>(path: string, init?: RequestInit, timeoutMs?: number): Promise<T> {
    const method = (init?.method || 'GET').toUpperCase();
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const plaintext = utf8(bodyText);
    const timestamp = String(Date.now());
    const nonce = newNonce();
    const encrypted = plaintext.length
      ? b64uEncode(encryptRequest(this.secretKey, nonce, plaintext))
      : undefined;
    // The signature covers the bytes that actually travel on the wire.
    const signature = signRequest(
      this.secretKey,
      method,
      path,
      timestamp,
      nonce,
      encrypted ? utf8(encrypted) : new Uint8Array(0),
    );

    let lastError: unknown = null;
    const candidates = this.candidates();
    for (let index = 0; index < candidates.length; index += 1) {
      const base = candidates[index];
      const controller = new AbortController();
      // Give the preferred (usually LAN) address a short window, then move on.
      // The final candidate keeps the full timeout for slow remote links.
      const baseTimeout = index < candidates.length - 1 ? 8_000 : 20_000;
      const limitMs = timeoutMs ?? baseTimeout;
      const timer = setTimeout(() => controller.abort(), limitMs);
      let response: Response;
      try {
        response = await fetch(`${base}${path}`, {
          ...init,
          method,
          body: encrypted,
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            ...(encrypted ? { 'Content-Type': 'text/plain; charset=utf-8' } : {}),
            'x-lt-device': this.deviceId,
            'x-lt-ts': timestamp,
            'x-lt-nonce': nonce,
            'x-lt-sig': signature,
            ...(init?.headers || {}),
          },
        });
      } catch (error) {
        clearTimeout(timer);
        lastError = error;
        continue;
      }
      clearTimeout(timer);

      const raw = await response.text();
      let payload = raw;
      const responseNonce = response.headers.get('x-lt-res-nonce');
      const responseEnc = response.headers.get('x-lt-res-enc');
      if (responseNonce && responseEnc) {
        try {
          payload = utf8Decode(
            decryptResponse(this.secretKey, responseNonce, b64uDecode(raw.trim())),
          );
        } catch {
          throw new Error('无法解密桌面端响应，请重新扫码配对');
        }
      }
      let data: unknown = null;
      try {
        data = payload ? JSON.parse(payload) : null;
      } catch {
        data = payload;
      }
      if (!response.ok) {
        if (response.status === 401) {
          lastError = new Error(
            '配对码已过期（30 分钟）或已在桌面被吊销，请在电脑上重新生成二维码再扫码',
          );
          // A relay can point at a different desktop and answer 401 while the
          // LAN address is fine. Try every candidate before giving up.
          if (index < candidates.length - 1) continue;
          throw lastError;
        }
        const message =
          data && typeof data === 'object' && 'error' in data
            ? cleanError(String((data as { error: unknown }).error))
            : `请求失败（${response.status}）`;
        // A relay whose SSH tunnel is down answers 502/503/504 while the LAN
        // address still works. Try the next address instead of giving up.
        if ([502, 503, 504].includes(response.status) && index < candidates.length - 1) {
          lastError = new Error(message);
          continue;
        }
        throw new Error(message);
      }
      this.baseUrl = base;
      return data as T;
    }

    if (lastError instanceof Error && lastError.name === 'AbortError') {
      throw new Error('连接超时，请检查服务器或桌面端是否在线');
    }
    throw new Error('无法连接桌面端：局域网地址和中转地址都不可用');
  }

  snapshot() {
    return this.request<Snapshot>('/companion/v1/snapshot');
  }

  /**
   * 长轮询：桌面端有任何写操作就立刻返回，最多等 waitMs 后返回当前版本号。
   * 版本号放在未参与签名的提示头里，因此不会改变已有的签名约定。
   */
  events(since: number, waitMs = 20_000) {
    return this.request<{ revision: number; changed: boolean }>(
      '/companion/v1/events',
      { headers: { 'x-lt-since': String(since) } },
      waitMs + 8_000,
    );
  }

  /// Best-effort server-side logout: remove this phone from the desktop's
  /// paired list so a used QR never stays visible as "logged in".
  revokeSelf() {
    return this.request<{ ok?: boolean }>('/companion/v1/device/revoke', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  capture(projectId: string, content: string, kind: 'todo' | 'quick_note' = 'todo') {
    return this.request<{ ok?: boolean; message?: string }>('/companion/v1/capture', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, content, kind }),
    });
  }

  setNoteStatus(noteId: string, done: boolean) {
    return this.request<{ ok?: boolean }>('/companion/v1/note/status', {
      method: 'POST',
      body: JSON.stringify({ note_id: noteId, done }),
    });
  }

  deleteEntry(entryId: string) {
    return this.request<{ ok: boolean }>('/companion/v1/entry/delete', {
      method: 'POST',
      body: JSON.stringify({ entry_id: entryId }),
    });
  }

  restoreEntry(entry: unknown) {
    return this.request<{ ok: boolean }>('/companion/v1/entry/restore', {
      method: 'POST',
      body: JSON.stringify({ entry }),
    });
  }

  runTodo(todoId: string, agentId?: string) {
    return this.request<{ ok: boolean; message: string }>('/companion/v1/run', {
      method: 'POST',
      body: JSON.stringify({ todo_id: todoId, agent_id: agentId || undefined }),
    });
  }

  stopTodo(todoId: string) {
    return this.request<{ ok: boolean; message: string }>('/companion/v1/stop', {
      method: 'POST',
      body: JSON.stringify({ todo_id: todoId }),
    });
  }

  setTodoStatus(todoId: string, status: 'open' | 'doing' | 'done' | 'failed') {
    return this.request<{ ok: boolean; message: string }>('/companion/v1/todo/status', {
      method: 'POST',
      body: JSON.stringify({ todo_id: todoId, status }),
    });
  }

  decideProposal(proposalId: string, action: 'approve' | 'reject' | 'split', message?: string) {
    return this.request<{ ok: boolean; message: string; commitHash?: string }>(
      '/companion/v1/proposal',
      {
        method: 'POST',
        body: JSON.stringify({ proposal_id: proposalId, action, message }),
      },
    );
  }

  personas() {
    return this.request<{ pools: PersonaPoolView[]; agents: AgentRef[] }>(
      '/companion/v1/personas',
    );
  }

  assignPersona(agentId: string, poolId: string | null) {
    return this.request<{ pools: PersonaPoolView[] }>('/companion/v1/persona/assign', {
      method: 'POST',
      body: JSON.stringify({ agent_id: agentId, pool_id: poolId }),
    });
  }

  createPersonaPool(name: string) {
    return this.request<PersonaPoolView>('/companion/v1/persona/pool/create', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  }

  renamePersonaPool(poolId: string, name: string) {
    return this.request<PersonaPoolView>('/companion/v1/persona/pool/rename', {
      method: 'POST',
      body: JSON.stringify({ pool_id: poolId, name }),
    });
  }

  deletePersonaPool(poolId: string) {
    return this.request<{ ok: boolean }>('/companion/v1/persona/pool/delete', {
      method: 'POST',
      body: JSON.stringify({ pool_id: poolId }),
    });
  }

  readPersona(poolId: string, name: string) {
    return this.request<{ content: string }>('/companion/v1/persona/read', {
      method: 'POST',
      body: JSON.stringify({ pool_id: poolId, name }),
    });
  }

  savePersona(poolId: string, name: string, content: string, base?: string) {
    return this.request<{ name: string; path: string }>('/companion/v1/persona/save', {
      method: 'POST',
      body: JSON.stringify({ pool_id: poolId, name, content, base }),
    });
  }

  deletePersona(poolId: string, name: string) {
    return this.request<{ ok: boolean }>('/companion/v1/persona/delete', {
      method: 'POST',
      body: JSON.stringify({ pool_id: poolId, name }),
    });
  }

  skills() {
    return this.request<{ skills: SkillView[] }>('/companion/v1/skills');
  }

  saveSkill(skill: Partial<SkillView> & { id: string; name: string }) {
    return this.request<SkillView>('/companion/v1/skill/save', {
      method: 'POST',
      body: JSON.stringify(skill),
    });
  }

  assignSkill(skillId: string, agentId: string, attached: boolean) {
    return this.request<SkillView>('/companion/v1/skill/assign', {
      method: 'POST',
      body: JSON.stringify({ skill_id: skillId, agent_id: agentId, attached }),
    });
  }

  deleteSkill(skillId: string) {
    return this.request<{ ok: boolean }>('/companion/v1/skill/delete', {
      method: 'POST',
      body: JSON.stringify({ skill_id: skillId }),
    });
  }
}
