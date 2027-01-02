import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Speech from 'expo-speech';

/**
 * 手机端 TTS 朗读：AI 助手与 Agent 对话回复用系统语音合成读出来。
 * 开关存在手机本地（AsyncStorage），与电脑端各自的 TTS 开关互不影响。
 */

const TTS_ENABLED_KEY = 'logtrace.tts.enabled.v1';
const TTS_RATE_KEY = 'logtrace.tts.rate.v1';

let enabled = false;
let rate = 1.0;
let loaded = false;

export async function loadTtsSettings(): Promise<void> {
  if (loaded) return;
  try {
    const [rawEnabled, rawRate] = await Promise.all([
      AsyncStorage.getItem(TTS_ENABLED_KEY),
      AsyncStorage.getItem(TTS_RATE_KEY),
    ]);
    enabled = rawEnabled === '1';
    const parsed = Number(rawRate);
    if (Number.isFinite(parsed) && parsed > 0) {
      rate = Math.min(2, Math.max(0.5, parsed));
    }
  } catch {
    // 读取失败保持默认
  } finally {
    loaded = true;
  }
}

export function isTtsEnabled(): boolean {
  return enabled;
}

export function getTtsRate(): number {
  return rate;
}

export async function setTtsEnabled(next: boolean): Promise<void> {
  enabled = next;
  if (!next) {
    await Speech.stop().catch(() => {});
  }
  await AsyncStorage.setItem(TTS_ENABLED_KEY, next ? '1' : '0').catch(() => {});
}

export async function setTtsRate(next: number): Promise<void> {
  rate = Math.min(2, Math.max(0.5, next));
  await AsyncStorage.setItem(TTS_RATE_KEY, String(rate)).catch(() => {});
}

/** 朗读一段回复；关闭开关或文本为空时什么也不做。 */
export function speakReply(text: string): void {
  if (!enabled) return;
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' 代码块已省略 ')
    .replace(/[#>*`_~\-]{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return;
  const excerpt = cleaned.length > 300 ? `${cleaned.slice(0, 300)}……` : cleaned;
  Speech.stop();
  Speech.speak(excerpt, { language: 'zh-CN', rate });
}

export function stopSpeaking(): void {
  void Speech.stop().catch(() => {});
}
