import { useCallback, useEffect, useState } from "react";
import { QrCode, RefreshCw, ShieldCheck, Smartphone, Wifi } from "lucide-react";
import { Modal } from "./Modal";
import { api, errText } from "../lib/api";
import { copyText } from "../lib/format";
import type {
  CompanionDevice,
  CompanionStatus,
  PairingInfo,
  RemoteRelayStatus,
  Snapshot,
} from "../lib/types";

type PairMode = "lan" | "public";

function urlKind(url: string): string {
  const host = url
    .replace(/^https?:\/\//i, "")
    .split("/")[0]
    .split(":")[0];
  if (host === "127.0.0.1" || host === "localhost") return "USB/本机";
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return "局域网";
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return "组网";
  return url.includes("workers.dev") || url.includes("/v1/room/") ? "公共中继" : "自建中继";
}

export function PhoneConnectModal({
  snapshot,
  onClose,
  onChanged,
  notify,
}: {
  snapshot: Snapshot;
  onClose: () => void;
  onChanged: () => Promise<void>;
  notify: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const [companion, setCompanion] = useState<CompanionStatus | null>(null);
  const [remoteRelay, setRemoteRelay] = useState<RemoteRelayStatus | null>(null);
  const [devices, setDevices] = useState<CompanionDevice[]>([]);
  const [mode, setMode] = useState<PairMode>("lan");
  const [pairing, setPairing] = useState<PairingInfo | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  const generate = useCallback(async (target: PairMode) => {
    setBusy(true);
    setError("");
    try {
      const info = await api.companionPairDevice(undefined, undefined, target);
      setPairing(info);
      setDevices(await api.companionDevices());
    } catch (e) {
      setPairing(null);
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [st, rr, list] = await Promise.all([
          api.companionStatus(),
          api.remoteRelayStatus().catch(() => null),
          api.companionDevices().catch(() => []),
        ]);
        if (!alive) return;
        setCompanion(st);
        setRemoteRelay(rr);
        setDevices(list);
        const preferred: PairMode = st.lan ? "lan" : "public";
        setMode(preferred);
        if (st.running) {
          await generate(preferred);
        } else {
          setBusy(false);
          setError("手机伴侣没有运行：请先开启并启动伴侣。");
        }
      } catch (e) {
        if (alive) {
          setBusy(false);
          setError(errText(e));
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [generate]);

  const switchMode = (next: PairMode) => {
    if (next === mode) return;
    setMode(next);
    void generate(next);
  };

  const restartCompanion = async () => {
    setBusy(true);
    setError("");
    try {
      if (!snapshot.config.companionEnabled) {
        await api.updateConfig({ ...snapshot.config, companionEnabled: true });
      }
      const st = await api.companionRestart();
      setCompanion(st);
      await onChanged();
      if (st.running) {
        await generate(mode);
      } else {
        setError("伴侣启动失败，请到「设置 → 手机配对」检查配置。");
      }
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  const enableLan = async () => {
    setBusy(true);
    setError("");
    try {
      await api.updateConfig({ ...snapshot.config, companionLan: true });
      const st = await api.companionRestart();
      setCompanion(st);
      await onChanged();
      setMode("lan");
      await generate("lan");
      notify("ok", "已开启局域网访问并生成局域网二维码");
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  const copyPayload = async () => {
    if (!pairing) return;
    const ok = await copyText(pairing.qrPayload);
    notify(ok ? "ok" : "error", ok ? "已复制配对码，可粘贴到手机手动配对" : "复制失败");
  };

  const pairedCount = devices.filter((item) => item.paired && !item.revoked).length;
  const publicReady = Boolean(remoteRelay?.url);

  return (
    <Modal
      title="连接手机"
      subtitle="扫码配对，扫完自动连上；也可以复制配对码到手机手动配对"
      onClose={onClose}
      footer={
        <>
          <span className="muted small">
            {pairedCount > 0 ? `已配对 ${pairedCount} 台手机 · ` : ""}
            二维码 30 分钟内有效，用一次即作废
          </span>
          <div className="grow" />
          <button className="btn ghost" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
        <button
          className={`btn sm ${mode === "lan" ? "primary" : "ghost"}`}
          onClick={() => switchMode("lan")}
          disabled={busy}
        >
          <Wifi size={13} /> 局域网（同一 Wi-Fi）
        </button>
        <button
          className={`btn sm ${mode === "public" ? "primary" : "ghost"}`}
          onClick={() => switchMode("public")}
          disabled={busy}
        >
          <ShieldCheck size={13} /> 公网（异地 / 强制公共中继）
        </button>
        <span className="muted small" style={{ lineHeight: 1.6 }}>
          {mode === "lan"
            ? "只含局域网地址，手机必须连接同一 Wi-Fi。"
            : "不含局域网地址，即使手机在同一 Wi-Fi 也会强制走公共中继。"}
        </span>
      </div>

      {error ? (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            background: "var(--surface-2, rgba(255,255,255,0.04))",
            border: "1px solid var(--border)",
            marginBottom: 12,
          }}
        >
          <div style={{ fontSize: 12.5, lineHeight: 1.7, marginBottom: 8 }}>{error}</div>
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            {companion ? (
              !companion.running ? (
                <button className="btn primary sm" onClick={restartCompanion} disabled={busy}>
                  <Smartphone size={12} /> {busy ? "启动中…" : "启动手机伴侣"}
                </button>
              ) : null
            ) : null}
            {mode === "lan" && companion?.running && !companion.lan ? (
              <button className="btn primary sm" onClick={enableLan} disabled={busy}>
                <Wifi size={12} /> {busy ? "处理中…" : "一键开启局域网"}
              </button>
            ) : null}
            {mode === "public" && !publicReady ? (
              <button
                className="btn primary sm"
                onClick={async () => {
                  setBusy(true);
                  try {
                    const next = await api.remoteRelayRestart();
                    setRemoteRelay(next);
                    notify(
                      "ok",
                      next.url ? "已重新连接公共中继，稍候片刻再生成二维码" : "当前构建没有内置中继地址",
                    );
                    if (next.url) await generate("public");
                  } catch (e) {
                    setError(errText(e));
                    setBusy(false);
                  }
                }}
                disabled={busy}
              >
                <RefreshCw size={12} /> 重连公共中继
              </button>
            ) : null}
            <button className="btn ghost sm" onClick={() => void generate(mode)} disabled={busy}>
              重试
            </button>
          </div>
        </div>
      ) : null}

      {pairing && pairing.urls.length > 0 ? (
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-start" }}>
          <div
            className="pairing-qr"
            style={{
              width: 208,
              height: 208,
              background: "#fff",
              borderRadius: 10,
              padding: 8,
              flex: "0 0 auto",
            }}
            dangerouslySetInnerHTML={{ __html: pairing.qrSvg }}
          />
          <div style={{ flex: "1 1 260px", minWidth: 240 }}>
            <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
              <button className="btn primary sm" onClick={copyPayload}>
                复制配对码
              </button>
              <button
                className="btn ghost sm"
                onClick={() => void generate(mode)}
                disabled={busy}
              >
                <QrCode size={12} /> {busy ? "生成中…" : "重新生成"}
              </button>
            </div>
            <div className="muted small" style={{ lineHeight: 1.8 }}>
              <strong style={{ color: "var(--text)" }}>这张二维码包含：</strong>
              {pairing.urls.map((url) => (
                <div key={url} className="mono" style={{ wordBreak: "break-all" }}>
                  [{urlKind(url)}] {url}
                </div>
              ))}
            </div>
            <div style={{ marginTop: 10 }}>
              <div className="muted small" style={{ marginBottom: 4, fontWeight: 600 }}>
                配对码原文（扫码不方便时，整段复制到手机手动配对）
              </div>
              <textarea
                readOnly
                value={pairing.qrPayload}
                onFocus={(event) => event.currentTarget.select()}
                style={{
                  width: "100%",
                  minHeight: 82,
                  padding: 8,
                  borderRadius: 8,
                  border: "1px solid var(--border)",
                  background: "var(--surface-2, rgba(255,255,255,0.04))",
                  color: "var(--muted)",
                  fontSize: 11,
                  lineHeight: 1.6,
                  fontFamily: "var(--mono, monospace)",
                  resize: "vertical",
                }}
              />
            </div>
          </div>
        </div>
      ) : busy ? (
        <div className="muted small" style={{ padding: "18px 0" }}>
          正在生成二维码…
        </div>
      ) : null}
    </Modal>
  );
}
