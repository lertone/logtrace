import { AlertTriangle, CheckCircle2, Info, Undo2, X } from "lucide-react";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: number;
  kind: "ok" | "error" | "info";
  message: string;
  action?: ToastAction;
  /** 进度条总时长（毫秒），默认 4000。 */
  duration?: number;
}

export function Toasts({ items, onClose }: { items: ToastItem[]; onClose: (id: number) => void }) {
  return (
    <div className="toast-stack">
      {items.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} role="status">
          <span
            className="toast-progress"
            style={{ animationDuration: `${t.duration ?? 4000}ms` }}
          />
          {t.kind === "ok" && <CheckCircle2 size={15} color="var(--ok)" />}
          {t.kind === "error" && <AlertTriangle size={15} color="var(--danger)" />}
          {t.kind === "info" && <Info size={15} color="var(--info)" />}
          <span className="toast-text">{t.message}</span>
          {t.action && (
            <button
              className="toast-action"
              onClick={() => {
                t.action?.onClick();
                onClose(t.id);
              }}
            >
              <Undo2 size={12} /> {t.action.label}
            </button>
          )}
          <button className="toast-close" onClick={() => onClose(t.id)} aria-label="关闭">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
