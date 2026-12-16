import type { Attachment } from "./types";

// items: 已导入附件库的记录；paths: 原始绝对路径（拖放时始终有值）。
type Sink = (items: Attachment[], paths: string[]) => void;
export type DropZone = { sink: Sink; rawPaths: boolean };

// Attachment-capable inputs register themselves here. The native Tauri drop
// event carries absolute paths, so the window can tell "dropped on an input"
// (attach the file) apart from "dropped anywhere else" (register by path).
const zones = new Map<string, DropZone>();

/**
 * `rawPaths` 用于只消费本地路径、不需要入库副本的输入（例如对话附件）。
 * 其余输入保持默认行为：先把文件导入附件库，再回调完整的附件元数据。
 */
export function registerDropZone(
  id: string,
  sink: Sink,
  options?: { rawPaths?: boolean },
) {
  const zone: DropZone = { sink, rawPaths: options?.rawPaths === true };
  zones.set(id, zone);
  return () => {
    if (zones.get(id) === zone) zones.delete(id);
  };
}

export function dropZoneAt(x: number, y: number): DropZone | null {
  const element = document.elementFromPoint(x, y);
  const node = element?.closest<HTMLElement>("[data-attach-zone]");
  const id = node?.getAttribute("data-attach-zone");
  return id ? zones.get(id) ?? null : null;
}

export function attachZoneProps(id?: string) {
  return id ? { "data-attach-zone": id } : {};
}
