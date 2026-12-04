import { NotebookPen, RefreshCw } from "lucide-react";

export function TopBar({
  title,
  subtitle,
  refreshing,
  onRefresh,
  onQuickCapture,
  captureDisabled,
}: {
  title: string;
  subtitle: string;
  refreshing: boolean;
  onRefresh: () => void;
  onQuickCapture: () => void;
  captureDisabled: boolean;
}) {
  return (
    <header className="topbar">
      <div className="topbar-titles">
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      <div className="topbar-actions">
        <button className="btn ghost icon" onClick={onRefresh} title="刷新快照">
          <RefreshCw size={15} className={refreshing ? "spin" : ""} />
        </button>
        <button className="btn primary" onClick={onQuickCapture} disabled={captureDisabled}>
          <NotebookPen size={14} /> 速记
        </button>
      </div>
    </header>
  );
}
