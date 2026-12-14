/**
 * 从 Agent 回复中提取它产出的文件路径。绝对 Windows 路径直接使用；
 * 相对的 assets/svg/a.svg 之类按会话工作目录展开，手机端才能下载。
 */
const FILE_EXT =
  /\.(pdf|md|markdown|html?|png|jpe?g|gif|webp|svg|bmp|mp4|mov|webm|mkv|mp3|wav|m4a|txt|json|jsonl|csv|xlsx?|docx?|pptx?|zip|tar|gz|7z|py|ts|tsx|js|jsx|css|scss|log)$/i;

export function extractArtifacts(text: string, baseDir = ''): string[] {
  const found = new Set<string>();
  const matches = text.match(/[A-Za-z]:\\[^\s"'`<>|?*\n]+/g) ?? [];
  for (const raw of matches) {
    const path = raw.replace(/[),.;:]+$/, '');
    if (!path.includes('\\')) continue;
    if (!FILE_EXT.test(path)) continue;
    found.add(path);
  }
  if (baseDir) {
    const relative = text.match(/[\w.\-()+]+(?:[\\/][\w.\-()+]+)+\.[A-Za-z0-9]{1,8}/g) ?? [];
    for (const raw of relative) {
      const path = raw.replace(/[),.;:]+$/, '');
      if (/^[A-Za-z]:/.test(path)) continue;
      if (!FILE_EXT.test(path)) continue;
      found.add(`${baseDir.replace(/[\\/]+$/, '')}\\${path.replace(/\//g, '\\')}`);
    }
  }
  return [...found].slice(0, 8);
}

export function fileBaseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** base64 → Uint8Array，用于把下载的产物写进缓存文件。 */
export function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
