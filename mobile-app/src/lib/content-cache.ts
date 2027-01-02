import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AgentRef, PersonaPoolView, SkillView } from './types';

/**
 * 人设与技能的本地副本：离线时页面先读这里，操作入队后联网再同步。
 * 只缓存展示所需的元数据，人设正文单独存草稿。
 */
const PERSONAS_KEY = 'logtrace.personas.cache.v1';
const SKILLS_KEY = 'logtrace.skills.cache.v1';
const DRAFTS_KEY = 'logtrace.personas.drafts.v1';
const CONTENTS_KEY = 'logtrace.personas.contents.v1';

export interface PersonaCache {
  pools: PersonaPoolView[];
  agents: AgentRef[];
}

/** 进程内缓存：第二次打开人设/技能页同步读取，不再先闪 Loading 再等 AsyncStorage。 */
let memoryPersona: PersonaCache | null = null;
let memorySkills: SkillView[] | null = null;

export function readPersonaCacheSync(): PersonaCache | null {
  return memoryPersona;
}

export function readSkillCacheSync(): SkillView[] | null {
  return memorySkills;
}

export async function readPersonaCache(): Promise<PersonaCache | null> {
  if (memoryPersona) return memoryPersona;
  try {
    const raw = await AsyncStorage.getItem(PERSONAS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersonaCache;
    if (Array.isArray(parsed.pools)) {
      memoryPersona = parsed;
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function writePersonaCache(data: PersonaCache): Promise<void> {
  memoryPersona = data;
  try {
    await AsyncStorage.setItem(PERSONAS_KEY, JSON.stringify(data));
  } catch {
    // 缓存失败不影响在线流程。
  }
}

export async function readSkillCache(): Promise<SkillView[] | null> {
  if (memorySkills) return memorySkills;
  try {
    const raw = await AsyncStorage.getItem(SKILLS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SkillView[];
    if (Array.isArray(parsed)) {
      memorySkills = parsed;
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function writeSkillCache(skills: SkillView[]): Promise<void> {
  memorySkills = skills;
  try {
    await AsyncStorage.setItem(SKILLS_KEY, JSON.stringify(skills));
  } catch {
    // 同上。
  }
}

function draftKey(poolId: string, name: string) {
  return `${poolId}/${name}`;
}

export async function readPersonaDraft(poolId: string, name: string): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(DRAFTS_KEY);
    if (!raw) return null;
    const drafts = JSON.parse(raw) as Record<string, string>;
    const value = drafts[draftKey(poolId, name)];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

export async function writePersonaDraft(
  poolId: string,
  name: string,
  content: string,
): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(DRAFTS_KEY);
    const drafts = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    drafts[draftKey(poolId, name)] = content;
    await AsyncStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
  } catch {
    // 同上。
  }
}

export async function clearPersonaDraft(poolId: string, name: string): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(DRAFTS_KEY);
    if (!raw) return;
    const drafts = JSON.parse(raw) as Record<string, string>;
    delete drafts[draftKey(poolId, name)];
    await AsyncStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
  } catch {
    // 同上。
  }
}

/** 在线读过的人设正文留一份，离线时还能查看和继续编辑。 */
export async function readPersonaContent(
  poolId: string,
  name: string,
): Promise<string | null> {
  try {
    const raw = await AsyncStorage.getItem(CONTENTS_KEY);
    if (!raw) return null;
    const contents = JSON.parse(raw) as Record<string, string>;
    const value = contents[draftKey(poolId, name)];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

export async function writePersonaContent(
  poolId: string,
  name: string,
  content: string,
): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(CONTENTS_KEY);
    const contents = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    contents[draftKey(poolId, name)] = content;
    await AsyncStorage.setItem(CONTENTS_KEY, JSON.stringify(contents));
  } catch {
    // 同上。
  }
}
