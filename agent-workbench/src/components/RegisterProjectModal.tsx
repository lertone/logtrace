import { useState } from "react";
import { GitBranch, FileText } from "lucide-react";
import { Modal } from "./Modal";

/// 登记项目前的显式确认：默认不写项目里的任何文件。Git 守卫会向
/// `.git/hooks` 写入 pre-commit / pre-push，可能拦截终端里的提交与推送；
/// 记账契约会改写 AGENTS.md / CLAUDE.md 等指令文件。两者都必须由用户勾选。
export function RegisterProjectModal({
  path,
  onClose,
  onConfirm,
}: {
  path: string;
  onClose: () => void;
  onConfirm: (options: { installGuard: boolean; injectContract: boolean }) => Promise<void>;
}) {
  const [installGuard, setInstallGuard] = useState(false);
  const [injectContract, setInjectContract] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      await onConfirm({ installGuard, injectContract });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="登记项目"
      subtitle="只登记到 Log Trace 账本，不修改项目内的任何文件"
      onClose={onClose}
      footer={
        <>
          <span className="muted small mono" title={path} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {path}
          </span>
          <div className="grow" />
          <button className="btn ghost" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={submit} disabled={busy}>
            {busy ? "登记中…" : "登记项目"}
          </button>
        </>
      }
    >
      <div className="register-options">
        <label className="register-option">
          <input
            type="checkbox"
            checked={installGuard}
            onChange={(e) => setInstallGuard(e.target.checked)}
          />
          <div>
            <strong>
              <GitBranch size={13} /> 同时安装 Git 守卫（可选）
            </strong>
            <p className="muted small">
              写入 .git/hooks/pre-commit 与 pre-push：提交前扫描敏感文件与密钥，推送前拦截未提交/敏感改动。
              终端里正常提交和推送也会经过检查，之后可在项目页随时卸载。
            </p>
          </div>
        </label>
        <label className="register-option">
          <input
            type="checkbox"
            checked={injectContract}
            onChange={(e) => setInjectContract(e.target.checked)}
          />
          <div>
            <strong>
              <FileText size={13} /> 同时注入记账契约（可选）
            </strong>
            <p className="muted small">
              在项目根目录写入 AGENTS.md / CLAUDE.md 等指令文件的契约段落，让 Agent 自动写 .logtrace 记录。
              之后也可在项目页手动注入。
            </p>
          </div>
        </label>
      </div>
    </Modal>
  );
}
