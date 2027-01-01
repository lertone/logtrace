/**
 * 从 Agent 回复中提取它产出的文件路径。绝对 Windows 路径直接使用；
 * 相对的 assets/svg/a.svg 之类按会话工作目录展开，手机端才能下载。
 */
const FILE_EXT =
  /\.(pdf|md|markdown|html?|png|jpe?g|gif|webp|svg|bmp|mp4|mov|webm|mkv|mp3|wav|m4a|txt|json|jsonl|csv|xlsx?|docx?|pptx?|zip|tar|gz|7z|py|ts|tsx|js|jsx|css|scss|log)$/i;

/** 去掉路径末尾的标点（中英文句读、右括号等）。 */
function trimPathTail(raw: string): string {
  return raw.replace(/[),.;:，。；：、）】\]]+$/, '');
}

export function extractArtifacts(text: string, baseDir = ''): string[] {
  const found = new Map<string, string>();
  const add = (path: string) => {
    // Windows 路径不区分大小写：同一文件被引用多次只保留第一次出现的写法。
    const key = path.toLowerCase();
    if (!found.has(key)) found.set(key, path);
  };
  // 绝对路径在中文标点处断开：AI 常用「、，。（）」把多个路径连在一起写。
  const matches = text.match(/[A-Za-z]:\\[^\s"'`<>|?*\n，。；：、（）【】《》「」！？]+/g) ?? [];
  for (const raw of matches) {
    const path = trimPathTail(raw);
    if (!path.includes('\\')) continue;
    if (!FILE_EXT.test(path)) continue;
    add(path);
  }
  if (baseDir) {
    const relative = /[\w.\-()+]+(?:[\\/][\w.\-()+]+)+\.[A-Za-z0-9]{1,8}/g;
    for (const match of text.matchAll(relative)) {
      const raw = match[0];
      const index = match.index ?? 0;
      // 紧挨着盘符、路径分隔符或单词字符时，它只是某个绝对路径的尾巴（例如
      // `C:\Users\HP\artgen\a.txt` 里的 `Users\HP\artgen\a.txt`），不能重复拼前缀。
      const before = index > 0 ? text[index - 1] : '';
      if (before && /[\w.\-()+\\/:]/.test(before)) continue;
      const path = trimPathTail(raw);
      if (/^[A-Za-z]:/.test(path)) continue;
      if (!FILE_EXT.test(path)) continue;
      add(`${baseDir.replace(/[\\/]+$/, '')}\\${path.replace(/\//g, '\\')}`);
    }
  }
  return [...found.values()].slice(0, 12);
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
