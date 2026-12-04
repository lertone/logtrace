import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";

export interface ToastItem {
  id: number;
  kind: "ok" | "error" | "info";
  message: string;
}

export function Toasts({ items, onClose }: { items: ToastItem[]; onClose: (id: number) => void }) {
  return (
    <div className="toast-stack">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.kind === "ok" && <CheckCircle2 size={15} color="var(--ok)" />}
          {t.kind === "error" && <AlertTriangle size={15} color="var(--danger)" />}
          {t.kind === "info" && <Info size={15} color="var(--info)" />}
          <span>{t.message}</span>
          <button className="toast-close" onClick={() => onClose(t.id)} aria-label="关闭">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
