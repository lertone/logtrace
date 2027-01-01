/**
 * 从 Agent 回复里提取它产出的本地文件路径。只认绝对 Windows 路径，
 * 避免把普通文本里的文件名误当成产物。
 */
const FILE_EXT =
  /\.(pdf|md|markdown|html?|png|jpe?g|gif|webp|svg|bmp|mp4|mov|webm|mkv|mp3|wav|m4a|txt|json|jsonl|csv|xlsx?|docx?|pptx?|zip|tar|gz|7z|py|ts|tsx|js|jsx|css|scss|log)$/i;

/** 去掉路径末尾的标点（中英文句读、右括号等）。 */
function trimPathTail(raw: string): string {
  return raw.replace(/[),.;:，。；：、）】\]]+$/, "");
}

export function extractArtifacts(text: string, baseDir = ""): string[] {
  const found = new Map<string, string>();
  const add = (path: string) => {
    const key = path.toLowerCase();
    if (!found.has(key)) found.set(key, path);
  };
  // 绝对路径在中文标点处断开：AI 常用「、，。（）」把多个路径连在一起写。
  const matches = text.match(/[A-Za-z]:\\[^\s"'`<>|?*\n，。；：、（）【】《》「」！？]+/g) ?? [];
  for (const raw of matches) {
    const path = trimPathTail(raw);
    if (!path.includes("\\")) continue;
    if (!FILE_EXT.test(path)) continue;
    add(path);
  }
  // 相对路径（如 assets/svg/a.svg）按会话工作目录展开，手机端也能直接下载。
  if (baseDir) {
    const relative = /[\w.\-()+]+(?:[\\/][\w.\-()+]+)+\.[A-Za-z0-9]{1,8}/g;
    for (const match of text.matchAll(relative)) {
      const raw = match[0];
      const index = match.index ?? 0;
      // 紧挨着盘符或路径分隔符时只是绝对路径的尾巴，避免拼出
      // `C:\Users\HP\Users\HP\...` 这种重复前缀。
      const before = index > 0 ? text[index - 1] : "";
      if (before && /[\w.\-()+\\/:]/.test(before)) continue;
      const path = trimPathTail(raw);
      if (/^[A-Za-z]:/.test(path)) continue;
      if (!FILE_EXT.test(path)) continue;
      add(`${baseDir.replace(/[\\/]+$/, "")}\\${path.replace(/\//g, "\\")}`);
    }
  }
  return [...found.values()].slice(0, 12);
}

export function fileBaseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** 文件路径的所在目录；不是文件路径时原样返回。 */
export function fileParent(path: string): string {
  const trimmed = path.trim().replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  return index > 2 ? trimmed.slice(0, index) : trimmed;
}

/** 绝对本地路径（Windows 盘符或 UNC），用于把对话里的路径变成可点击的。 */
export function isLocalPath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length < 3 || trimmed.includes("\n")) return false;
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(trimmed);
}

export function looksLikeFile(path: string): boolean {
  return FILE_EXT.test(path.trim());
}
