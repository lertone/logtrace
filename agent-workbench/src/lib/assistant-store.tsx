import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api, errText } from "./api";
import type { AssistantChatMessage, AssistantStatus } from "./types";

const STORAGE_KEY = "logtrace.assistant.messages";

interface AssistantStore {
  status: AssistantStatus | null;
  ready: boolean;
  messages: AssistantChatMessage[];
  input: string;
  sending: boolean;
  managerMode: boolean;
  setManagerMode: (value: boolean) => void;
  setInput: (value: string) => void;
  send: (text?: string) => Promise<void>;
  refreshStatus: () => Promise<void>;
  clear: () => void;
}

const AssistantContext = createContext<AssistantStore | null>(null);

function loadMessages(): AssistantChatMessage[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m) =>
          m &&
          (m.role === "user" || m.role === "assistant") &&
          typeof m.content === "string",
      )
      .slice(-40);
  } catch {
    return [];
  }
}

/**
 * Assistant state lives above the page so switching navigation never drops a
 * conversation or cancels an in-flight reply. Messages are also persisted so a
 * restart doesn't lose the thread.
 */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [messages, setMessages] = useState<AssistantChatMessage[]>(loadMessages);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [managerMode, setManagerMode] = useState(
    () => localStorage.getItem("logtrace.assistant.manager") !== "0",
  );

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.assistantStatus());
    } catch {
      // Status is best-effort; the page still renders.
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-40)));
    } catch {
      // Storage is optional.
    }
  }, [messages]);

  useEffect(() => {
    localStorage.setItem("logtrace.assistant.manager", managerMode ? "1" : "0");
  }, [managerMode]);

  const ready = !!status?.enabled && !!status.keyPresent && !!status.model;

  const send = useCallback(
    async (text?: string) => {
      const content = (text ?? input).trim();
      if (!content || sending || !ready) return;
      const next: AssistantChatMessage[] = [...messages, { role: "user", content }];
      setMessages(next);
      setInput("");
      setSending(true);
      try {
        if (managerMode) {
          const result = await api.assistantManage(next);
          setMessages([
            ...next,
            { role: "assistant", content: result.reply, actions: result.actions },
          ]);
        } else {
          const reply = await api.assistantChat(next);
          setMessages([...next, { role: "assistant", content: reply }]);
        }
      } catch (e) {
        setMessages([
          ...next,
          { role: "assistant", content: `请求失败：${errText(e)}` },
        ]);
      } finally {
        setSending(false);
      }
    },
    [input, managerMode, messages, ready, sending],
  );

  const clear = useCallback(() => setMessages([]), []);

  const value = useMemo(
    () => ({
      status,
      ready,
      messages,
      input,
      sending,
      managerMode,
      setManagerMode,
      setInput,
      send,
      refreshStatus,
      clear,
    }),
    [
      status,
      ready,
      messages,
      input,
      sending,
      managerMode,
      refreshStatus,
      clear,
      send,
    ],
  );

  return (
    <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>
  );
}

export function useAssistant(): AssistantStore {
  const ctx = useContext(AssistantContext);
  if (!ctx) throw new Error("useAssistant must be used inside AssistantProvider");
  return ctx;
}
