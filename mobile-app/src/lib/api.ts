import type {
  AgentRef,
  PersonaPoolView,
  SkillView,
  Snapshot,
} from './types';

export interface PairPayload {
  baseUrl: string;
  token: string;
}

export function normalizeBaseUrl(raw: string): string {
  let value = (raw || '').trim();
  if (!value) throw new Error('请填写服务器地址');
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  return value.replace(/\/+$/, '');
}

export function parsePairPayload(raw: string): PairPayload | null {
  const text = (raw || '').trim();
  if (!text) return null;
  try {
    const data = JSON.parse(text);
    if (data && data.token) {
      return {
        baseUrl: normalizeBaseUrl(data.baseUrl || data.base || data.url || ''),
        token: String(data.token),
      };
    }
  } catch {
    // Not JSON, try URL below.
  }
  try {
    const url = new URL(text);
    const token = url.searchParams.get('token') || url.searchParams.get('pair');
    const base =
      url.searchParams.get('base') ||
      url.searchParams.get('baseUrl') ||
      url.searchParams.get('url') ||
      url.origin;
    if (token) return { baseUrl: normalizeBaseUrl(base), token };
  } catch {
    // Not a URL either.
  }
  return null;
}

export class CompanionApi {
  readonly baseUrl: string;
  readonly token: string;

  constructor(baseUrl: string, token: string) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.token = token.trim();
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.token}`,
          ...(init?.headers || {}),
        },
      });
      const text = await response.text();
      let data: unknown = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = text;
      }
      if (!response.ok) {
        const message =
          data && typeof data === 'object' && 'error' in data
            ? String((data as { error: unknown }).error)
            : `请求失败（${response.status}）`;
        throw new Error(message);
      }
      return data as T;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error('连接超时，请检查服务器或桌面端是否在线');
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  snapshot() {
    return this.request<Snapshot>('/companion/v1/snapshot');
  }

  capture(projectId: string, content: string, kind: 'todo' | 'quick_note' = 'todo') {
    return this.request<{ ok?: boolean; message?: string }>('/companion/v1/capture', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, content, kind }),
    });
  }

  runTodo(todoId: string) {
    return this.request<{ ok: boolean; message: string }>('/companion/v1/run', {
      method: 'POST',
      body: JSON.stringify({ todo_id: todoId }),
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
