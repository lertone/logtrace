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
import type {
  AssistantChatMessage,
  AssistantConversation,
  AssistantMode,
  AssistantStatus,
} from "./types";

const CONVERSATIONS_KEY = "logtrace.assistant.conversations.v2";
const ACTIVE_KEY = "logtrace.assistant.active";
const MODE_KEY = "logtrace.assistant.mode";

export interface AssistantStore {
  status: AssistantStatus | null;
  ready: boolean;
  conversations: AssistantConversation[];
  activeId: string;
  messages: AssistantChatMessage[];
  input: string;
  sending: boolean;
  mode: AssistantMode;
  setMode: (mode: AssistantMode) => void;
  setActive: (id: string) => void;
  newConversation: () => void;
  deleteConversation: (id: string) => void;
  setInput: (value: string) => void;
  send: (text?: string) => Promise<void>;
  regenerate: () => Promise<void>;
  refreshStatus: () => Promise<void>;
  clear: () => void;
}

const AssistantContext = createContext<AssistantStore | null>(null);

function newConversation(): AssistantConversation {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `conv-${Date.now()}`;
  return {
    id,
    title: "新对话",
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function loadConversations(): AssistantConversation[] {
  try {
    const raw = localStorage.getItem(CONVERSATIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const list = parsed.filter(
          (c) =>
            c &&
            typeof c.id === "string" &&
            Array.isArray(c.messages) &&
            c.messages.every(
              (m: AssistantChatMessage) =>
                m &&
                (m.role === "user" || m.role === "assistant") &&
                typeof m.content === "string",
            ),
        );
        if (list.length > 0) return list;
      }
    }
    // Migrate the single-thread thread from the previous version.
    const legacy = localStorage.getItem("logtrace.assistant.messages");
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const first = parsed.find(
          (m: AssistantChatMessage) => m.role === "user" && m.content,
        );
        const conv: AssistantConversation = {
          id: `conv-${Date.now()}`,
          title: first ? first.content.slice(0, 24) : "历史对话",
          messages: parsed,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        localStorage.removeItem("logtrace.assistant.messages");
        return [conv];
      }
    }
  } catch {
    // Ignore malformed local state.
  }
  return [newConversation()];
}

function loadMode(): AssistantMode {
  const raw = localStorage.getItem(MODE_KEY);
  if (raw === "read" || raw === "execute" || raw === "manage") return raw;
  return "manage";
}

/**
 * Assistant state lives above the page so navigation never cancels an
 * in-flight reply. Multiple conversations are persisted locally.
 */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [conversations, setConversations] =
    useState<AssistantConversation[]>(loadConversations);
  const [activeId, setActiveId] = useState(
    () => localStorage.getItem(ACTIVE_KEY) ?? "",
  );
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [mode, setModeState] = useState<AssistantMode>(loadMode);

  const active =
    conversations.find((c) => c.id === activeId) ?? conversations[0];
  const messages = active?.messages ?? [];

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
