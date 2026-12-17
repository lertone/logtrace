import { useEffect, useRef, useState } from "react";
import { ChevronDown, Power, Smartphone, X } from "lucide-react";
import { useDialog } from "./Dialog";
import { api, errText } from "../lib/api";
import type { CompanionDevice } from "../lib/types";

/// 手机端每次长轮询认证都会刷新 lastSeenAt（桌面端节流到 10 秒写一次），
/// 超过这个窗口没有任何认证，就当作手机已经断开。
const ONLINE_WINDOW_MS = 35_000;
const POLL_MS = 4_000;

const SCOPE_LABELS: Record<string, string> = {
  all: "全部权限",
  read: "读取",
  capture: "速记/待办",
  run: "执行",
  manage: "审批管理",
};

function peerKind(peer?: string): string {
  const p = (peer || "").trim();
  if (!p || p === "127.0.0.1" || p === "::1" || p === "localhost" || p === "local") {
    return "USB / 中继";
  }
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(p)) return "局域网";
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(p)) return "组网";
  return "远程直连";
}

function peerDetail(peer?: string): string {
  const p = (peer || "").trim();
  if (!p) return "未知链路";
  if (p === "127.0.0.1" || p === "::1" || p === "localhost" || p === "local") {
    return "回环（USB 数据线或中继隧道）";
  }
  return `${peerKind(p)} · ${p}`;
}

function seenLabel(ms: number): string {
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 10_000) return "刚刚";
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  return new Date(ms).toLocaleString("zh-CN");
}

function clock(ms: number): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * 顶部栏的已连接手机提醒：手机在线时显示绿色脉动胶囊（设备名 + 链路），
 * 点开查看设备 ID、权限、最近活跃、租约到期等设备信息。
 */
export function PhonePresence({
  onOpenPhoneConnect,
  onNotify,
}: {
  onOpenPhoneConnect?: () => void;
  onNotify?: (kind: "ok" | "error" | "info", message: string) => void;
}) {
  const dialog = useDialog();
  const [device, setDevice] = useState<CompanionDevice | null>(null);
  const [open, setOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [, setNow] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const list = await api.companionDevices();
        if (!alive) return;
        const now = Date.now();
        const current =
          list
            .filter(
              (item) => item.paired && !item.revoked && now - item.lastSeenAt < ONLINE_WINDOW_MS,
            )
            .sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0] ?? null;
        setDevice(current);
        if (!current) setOpen(false);
      } catch {
        if (!alive) return;
        setDevice(null);
        setOpen(false);
      }
    };
    void load();
    const timer = window.setInterval(load, POLL_MS);
    const onWake = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      alive = false;
      window.clearInterval(timer);
