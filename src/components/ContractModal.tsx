import { useEffect, useState } from "react";
import { Modal } from "./Modal";
import { api } from "../lib/api";

export function ContractModal({
  projectName,
  onClose,
}: {
  projectName: string;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    api
      .contractTemplate(projectName)
      .then(setText)
      .catch(() => setText("读取契约模板失败"));
  }, [projectName]);
  return (
    <Modal
      wide
      title="全局记账契约（注入到项目根目录的内容）"
      subtitle={`项目：${projectName} · 这是写入 CLAUDE.md / AGENTS.md 等的实际文本`}
      onClose={onClose}
      footer={
        <button className="btn primary" onClick={onClose}>
          知道了
        </button>
      }
    >
      <pre className="contract-preview">{text || "加载中…"}</pre>
    </Modal>
  );
}