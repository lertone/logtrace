import type { Attachment } from "./types";

type Sink = (items: Attachment[]) => void;

// Attachment-capable inputs register themselves here. The native Tauri drop
// event carries absolute paths, so the window can tell "dropped on an input"
// (attach the file) apart from "dropped anywhere else" (register by path).
const zones = new Map<string, Sink>();

export function registerDropZone(id: string, sink: Sink) {
  zones.set(id, sink);
  return () => {
    if (zones.get(id) === sink) zones.delete(id);
  };
}

export function dropZoneAt(x: number, y: number): Sink | null {
  const element = document.elementFromPoint(x, y);
  const node = element?.closest<HTMLElement>("[data-attach-zone]");
  const id = node?.getAttribute("data-attach-zone");
  return id ? zones.get(id) ?? null : null;
}

export function attachZoneProps(id?: string) {
  return id ? { "data-attach-zone": id } : {};
}
