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
import { speakIfEnabled } from "./speech";
import type {
  AssistantChatMessage,
  AssistantConversation,
  AssistantMode,
  AssistantStatus,
  Attachment,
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
  send: (text?: string, attachments?: Attachment[]) => Promise<void>;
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
  // Never restore execute permission across restarts; it must be re-chosen.
  const raw = localStorage.getItem(MODE_KEY);
  if (raw === "read" || raw === "manage") return raw;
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
    if (!conversations.some((c) => c.id === activeId) && conversations[0]) {
      setActiveId(conversations[0].id);
    }
  }, [activeId, conversations]);

  useEffect(() => {
    try {
      localStorage.setItem(
        CONVERSATIONS_KEY,
        JSON.stringify(conversations.slice(-30)),
      );
    } catch {
      // Storage is optional.
    }
  }, [conversations]);

  useEffect(() => {
    if (active?.id) localStorage.setItem(ACTIVE_KEY, active.id);
  }, [active?.id]);

  useEffect(() => {
    localStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  const ready = !!status?.enabled && !!status?.keyPresent && !!status?.model;

  const patch = useCallback(
    (
      id: string,
      updater: (conversation: AssistantConversation) => AssistantConversation,
    ) => {
      setConversations((list) =>
        list.map((c) => (c.id === id ? updater(c) : c)),
      );
    },
    [],
  );

  const request = useCallback(
    async (id: string, requestMessages: AssistantChatMessage[]) => {
      setSending(true);
      const started = performance.now();
      try {
        const result = await api.assistantManage(requestMessages, mode);
        const reply: AssistantChatMessage = {
          role: "assistant",
          content: result.reply,
          thinking: result.thinking,
          actions: result.actions,
          elapsedMs: Math.round(performance.now() - started),
        };
        patch(id, (c) => ({
          ...c,
          messages: [...c.messages, reply],
          updatedAt: Date.now(),
        }));
        if (result.reply.trim()) {
          speakIfEnabled(result.reply);
        }
      } catch (e) {
        patch(id, (c) => ({
          ...c,
          messages: [
            ...c.messages,
            {
              role: "assistant",
              content: `请求失败：${errText(e)}`,
              error: true,
              elapsedMs: Math.round(performance.now() - started),
            },
          ],
          updatedAt: Date.now(),
        }));
      } finally {
        setSending(false);
      }
    },
    [mode, patch],
  );

  const send = useCallback(
    async (text?: string, attachments?: Attachment[]) => {
      const content = (text ?? input).trim();
      const files = attachments ?? [];
      if ((!content && files.length === 0) || sending || !ready || !active) return;
      const id = active.id;
      const next: AssistantChatMessage[] = [
        ...active.messages,
        { role: "user", content: content || "（附件）", attachments: files },
      ];
      setInput("");
      patch(id, (c) => ({
        ...c,
        title:
          c.messages.length === 0
            ? (content || files[0]?.name || "附件").slice(0, 24) || "新对话"
            : c.title,
        messages: next,
        updatedAt: Date.now(),
      }));
      await request(id, next);
    },
    [active, input, patch, ready, request, sending],
  );

  const regenerate = useCallback(async () => {
    if (sending || !ready || !active) return;
    const lastUser = active.messages
      .map((m) => m.role)
      .lastIndexOf("user");
    if (lastUser < 0) return;
    const trimmed = active.messages.slice(0, lastUser + 1);
    patch(active.id, (c) => ({
      ...c,
      messages: trimmed,
      updatedAt: Date.now(),
    }));
    await request(active.id, trimmed);
  }, [active, patch, ready, request, sending]);

  const newChat = useCallback(() => {
    const conv = newConversation();
    setConversations((list) => [...list, conv]);
    setActiveId(conv.id);
    setInput("");
  }, []);

  const deleteConversation = useCallback(
    (id: string) => {
      setConversations((list) => {
        const next = list.filter((c) => c.id !== id);
        return next.length > 0 ? next : [newConversation()];
      });
    },
    [],
  );

  const clear = useCallback(() => {
    if (!active) return;
    patch(active.id, (c) => ({
      ...c,
      messages: [],
      title: "新对话",
      updatedAt: Date.now(),
    }));
  }, [active, patch]);

  const setMode = useCallback((value: AssistantMode) => {
    setModeState(value);
  }, []);

  const value = useMemo(
    () => ({
      status,
      ready,
      conversations,
      activeId: active?.id ?? "",
      messages,
      input,
      sending,
      mode,
      setMode,
      setActive: setActiveId,
      newConversation: newChat,
      deleteConversation,
      setInput,
      send,
      regenerate,
      refreshStatus,
      clear,
    }),
    [
      status,
      ready,
      conversations,
      active?.id,
      messages,
      input,
      sending,
      mode,
      setMode,
      newChat,
      deleteConversation,
      send,
      regenerate,
      refreshStatus,
      clear,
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
