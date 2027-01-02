/**
 * 提示音：用 WebAudio 现场合成一段短促的提示音，不依赖任何音频资源文件，
 * 也无需联网。用户可在设置里关闭（config.notificationSound）。
 *
 * 浏览器/WebView 的自动播放策略要求先有用户手势，这里的 AudioContext 可能
 * 在首次播放时被拒绝，失败静默忽略，不影响业务。
 */

let ctx: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (ctx) return ctx;
  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
    return ctx;
  } catch {
    return null;
  }
}

/**
 * 播放一段两音提示音。`urgent` 为 true 时用略低且更急促的节奏表示失败类事件。
 * @param urgent 是否使用「警示」音（失败、错误类通知）
 */
export function playChime(urgent = false) {
  const audio = audioContext();
  if (!audio) return;
  try {
    if (audio.state === "suspended") void audio.resume();
    const now = audio.currentTime;
    // 两个正弦音，频率差一个纯四度，听感柔和；urgent 时整体降调。
    const base = urgent ? 440 : 660;
    const second = urgent ? 330 : 880;
    const peak = 0.12;
    const duration = urgent ? 0.16 : 0.22;

    for (const [start, freq] of [
      [0, base],
      [urgent ? 0.14 : 0.16, second],
    ] as const) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + start);
      gain.gain.setValueAtTime(0, now + start);
      gain.gain.linearRampToValueAtTime(peak, now + start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + duration);
      osc.connect(gain).connect(audio.destination);
      osc.start(now + start);
      osc.stop(now + start + duration + 0.02);
    }
  } catch {
    // 播放失败不应影响通知本身。
  }
}
