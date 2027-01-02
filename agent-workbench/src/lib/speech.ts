/**
 * AI 助手 / Agent 对话的 TTS 朗读（浏览器内置语音合成，无需联网和额外依赖）。
 * 由设置里的 `config.ttsEnabled` 开关控制；默认关闭，避免一装上就突然出声。
 * 任何合成失败都静默忽略，不影响对话本身。
 */

let speaking = false;

// 由 App 在快照更新时同步设置里的 TTS 开关与语速。
let ttsEnabled = false;
let ttsRate = 1.0;

/** 同步设置里的 TTS 开关和语速；关闭时立即停掉正在进行的朗读。 */
export function configureSpeech(enabled: boolean, rate?: number) {
  ttsEnabled = enabled;
  if (typeof rate === "number" && Number.isFinite(rate)) {
    ttsRate = Math.min(2, Math.max(0.5, rate));
  }
  if (!enabled) stopSpeaking();
}

/** 当前是否开启 TTS 朗读。 */
export function isTtsEnabled(): boolean {
  return ttsEnabled;
}

/** 按设置开关朗读：关闭时什么都不做。 */
export function speakIfEnabled(text: string): boolean {
  if (!ttsEnabled) return false;
  return speak(text, { rate: ttsRate });
}

/** 当前环境是否具备语音合成能力。 */
export function canSpeak(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/** 停止正在进行的朗读（切换对话、关闭开关、组件卸载时调用）。 */
export function stopSpeaking() {
  if (!canSpeak()) return;
  try {
    window.speechSynthesis.cancel();
    speaking = false;
  } catch {
    // 忽略
  }
}

/**
 * 朗读一段文本。过长或空文本直接忽略。
 * @returns 是否真正开始了朗读
 */
export function speak(text: string, opts?: { rate?: number; pitch?: number }): boolean {
  if (!canSpeak()) return false;
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " 代码块已省略 ")
    .replace(/[#>*`_~\-]{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return false;
  // 过长的回复只读前 300 字，避免一讲就是几分钟。
  const excerpt = cleaned.length > 300 ? `${cleaned.slice(0, 300)}……` : cleaned;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(excerpt);
    utterance.lang = "zh-CN";
    utterance.rate = opts?.rate ?? 1.05;
    utterance.pitch = opts?.pitch ?? 1;
    const zhVoice = synth
      .getVoices()
      .find((v) => v.lang?.toLowerCase().startsWith("zh"));
    if (zhVoice) utterance.voice = zhVoice;
    utterance.onend = () => {
      speaking = false;
    };
    utterance.onerror = () => {
      speaking = false;
    };
    speaking = true;
    synth.speak(utterance);
    return true;
  } catch {
    speaking = false;
    return false;
  }
}

/** 是否有朗读在进行中。 */
export function isSpeaking(): boolean {
  return speaking;
}
