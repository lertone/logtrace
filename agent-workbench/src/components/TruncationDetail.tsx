import { useEffect, useState } from "react";
import { Modal } from "./Modal";

interface Detail {
  title: string;
  text: string;
}

/**
 * Lines clamped by CSS hide the overflow. Any element marked with
 * `data-expandable` becomes clickable and opens the full text in a modal.
 * The element can provide `data-expandable-title` and
 * `data-expandable-text`; otherwise its textContent is used.
 */
export function TruncationDetailHost() {
  const [detail, setDetail] = useState<Detail | null>(null);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const node = target?.closest<HTMLElement>("[data-expandable]");
      if (!node) return;
      // Do not hijack clicks on interactive controls inside the row.
      if (target?.closest("button,a,input,textarea,select")) return;
      const text =
        node.getAttribute("data-expandable-text") || node.textContent || "";
      if (!text.trim()) return;
      setDetail({
        title: node.getAttribute("data-expandable-title") || "详情",
        text: text.trim(),
      });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  if (!detail) return null;
  return (
    <Modal title={detail.title} onClose={() => setDetail(null)} wide>
      <div className="truncation-detail">{detail.text}</div>
    </Modal>
  );
}
