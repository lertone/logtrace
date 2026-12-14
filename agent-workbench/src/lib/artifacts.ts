/**
 * 从 Agent 回复里提取它产出的本地文件路径。只认绝对 Windows 路径，
 * 避免把普通文本里的文件名误当成产物。
 */
const FILE_EXT =
  /\.(pdf|md|markdown|html?|png|jpe?g|gif|webp|svg|bmp|mp4|mov|webm|mkv|mp3|wav|m4a|txt|json|jsonl|csv|xlsx?|docx?|pptx?|zip|tar|gz|7z|py|ts|tsx|js|jsx|css|scss|log)$/i;

export function extractArtifacts(text: string, baseDir = ""): string[] {
  const found = new Set<string>();
  const matches = text.match(/[A-Za-z]:\\[^\s"'`<>|?*\n]+/g) ?? [];
  for (const raw of matches) {
    const path = raw.replace(/[),.;:]+$/, "");
    if (!path.includes("\\")) continue;
    if (!FILE_EXT.test(path)) continue;
    found.add(path);
  }
  // 相对路径（如 assets/svg/a.svg）按会话工作目录展开，手机端也能直接下载。
  if (baseDir) {
    const relative = text.match(/[\w.\-()+]+(?:[\\/][\w.\-()+]+)+\.[A-Za-z0-9]{1,8}/g) ?? [];
    for (const raw of relative) {
      const path = raw.replace(/[),.;:]+$/, "");
      if (/^[A-Za-z]:/.test(path)) continue;
      if (!FILE_EXT.test(path)) continue;
      found.add(`${baseDir.replace(/[\\/]+$/, "")}\\${path.replace(/\//g, "\\")}`);
    }
  }
  return [...found].slice(0, 8);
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
