import { useState } from "react";
import { Rocket, Sparkles } from "lucide-react";
import { Modal } from "./Modal";
import { api, errText } from "../lib/api";
import type { DevCleanupResult } from "../lib/types";

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function CleanupModal({
  onClose,
  notify,
}: {
  onClose: () => void;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [phase, setPhase] = useState<"idle" | "launching" | "done">("idle");
  const [result, setResult] = useState<DevCleanupResult | null>(null);

  const launch = async () => {
    setPhase("launching");
    try {
      const r = await api.cleanupDevArtifacts();
      setResult(r);
      setPhase("done");
      notify(
        r.removed > 0 ? "ok" : "info",
        r.removed > 0
          ? `清理完成，释放 ${fmtSize(r.freed)}`
          : "没有可清理的缓存（或文件正被占用）",
      );
    } catch (e) {
      setPhase("idle");
      notify("error", errText(e));
    }
  };

  return (
    <Modal
      title="清理加速"
      subtitle="清理 Debug/Release 编译缓存、Vite 缓存、前端构建产物和旧备份；不会触碰账本正文、项目文件或测试数据"
      onClose={onClose}
      footer={
        phase === "done" ? (
          <button className="btn primary" onClick={onClose}>
            完成
          </button>
        ) : (
          <>
            <button className="btn ghost" onClick={onClose} disabled={phase === "launching"}>
              取消
            </button>
            <button className="btn primary rocket-fire" onClick={launch} disabled={phase === "launching"}>
              <Rocket size={14} className={phase === "launching" ? "rocket-fly" : ""} />
              {phase === "launching" ? "点火中…" : "点火清理"}
            </button>
          </>
        )
      }
    >
      <div className={`cleanup-scene ${phase}`}>
        <div className="cleanup-stars">
          <Sparkles size={13} />
          <Sparkles size={9} />
          <Sparkles size={11} />
        </div>
        <div className="cleanup-rocket">
          <Rocket size={38} />
        </div>
        <div className="cleanup-label">
          {phase === "idle" && "准备清理构建垃圾"}
          {phase === "launching" && "正在点火、清理缓存…"}
          {phase === "done" && `释放 ${fmtSize(result?.freed ?? 0)}`}
        </div>
      </div>

      <div className="cleanup-list">
        <div>
          <strong>src-tauri/target/debug</strong>
          <span>
            Rust Debug 编译缓存。每次 <span className="mono">tauri dev</span> 重新链接都会产生新的
            .pdb / .rlib / 依赖产物，几轮下来涨到几 GB 很正常；它不是安装包，删掉后下次构建会重新生成。
          </span>
        </div>
        <div>
          <strong>src-tauri/target/release/build</strong>
          <span>
            Release 旧构建脚本产物。每次重新构建都会留下新的 hash 目录和旧 exe 副本，通常占 2–3GB；
            清理它不会删除当前的 <span className="mono">target/release/Log Trace.exe</span>，应用照常运行。
          </span>
        </div>
        <div>
          <strong>~/.agent-ledger/injected/backups</strong>
          <span>
            账本、契约与人设文件的旧备份。只保留设置里的「备份保留数量」，其余一起清理，避免备份越积越多。
          </span>
        </div>
        <div>
          <strong>node_modules/.vite</strong>
          <span>前端依赖预构建缓存，下一次 npm run dev 自动重建</span>
        </div>
        <div>
          <strong>dist</strong>
          <span>前端构建产物，下一次 npm run build 自动生成</span>
        </div>
      </div>

      {result && (
        <div className="cleanup-result">
          <div>
            已清理 <strong>{result.removed}</strong> 项，释放{" "}
            <strong>{fmtSize(result.freed)}</strong>
          </div>
          {result.items.map((item) => (
            <div key={item.path} className="cleanup-item">
              <span>{item.label}</span>
              <em>{fmtSize(item.size)}</em>
              <span className={item.removed ? "ok" : "muted"}>
                {item.removed ? "已删除" : item.note || "跳过"}
              </span>
            </div>
          ))}
          {result.notes.map((n) => (
            <div key={n} className="muted small">
              · {n}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
