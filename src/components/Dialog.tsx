import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AlertTriangle, Info, X } from "lucide-react";

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export interface PromptOptions extends ConfirmOptions {
  defaultValue?: string;
  placeholder?: string;
  allowEmpty?: boolean;
}

interface DialogRequest {
  kind: "confirm" | "prompt";
  options: ConfirmOptions;
  resolve: (value: boolean | string | null) => void;
}

interface DialogApi {
  confirm: (options: ConfirmOptions | string) => Promise<boolean>;
  prompt: (options: PromptOptions | string) => Promise<string | null>;
}

const DialogContext = createContext<DialogApi | null>(null);

function normalize(options: ConfirmOptions | string): ConfirmOptions {
  return typeof options === "string" ? { message: options } : options;
}

export function DialogProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<DialogRequest | null>(null);
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const requestRef = useRef<DialogRequest | null>(null);
  requestRef.current = request;
  const valueRef = useRef("");
  valueRef.current = value;

  const close = useCallback((result: boolean | string | null) => {
    requestRef.current?.resolve(result);
    setRequest(null);
  }, []);

  const confirm = useCallback(
    (options: ConfirmOptions | string) =>
      new Promise<boolean>((resolve) => {
        setValue("");
        setRequest({
          kind: "confirm",
          options: normalize(options),
          resolve: (v) => resolve(v === true),
        });
      }),
    [],
  );

  const prompt = useCallback(
    (options: PromptOptions | string) =>
      new Promise<string | null>((resolve) => {
        const opts = normalize(options) as PromptOptions;
        setValue(opts.defaultValue ?? "");
        setRequest({
          kind: "prompt",
          options: opts,
          resolve: (v) => resolve(typeof v === "string" ? v : null),
        });
      }),
    [],
  );

  // Focus the actionable control so Enter/Escape work without a mouse.
  useEffect(() => {
    if (!request) return;
    const timer = window.setTimeout(() => {
      if (request.kind === "prompt") inputRef.current?.focus();
      else confirmRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [request]);

  // Shared keyboard handling. `isComposing` / keyCode 229 guard against the
  // Enter that confirms an IME candidate (Chinese input) closing the dialog.
  useEffect(() => {
    if (!request) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close(request.kind === "prompt" ? null : false);
        return;
      }
      if (e.key !== "Enter") return;
      if (request.kind === "prompt") {
        const opts = request.options as PromptOptions;
        if (!opts.allowEmpty && valueRef.current.trim().length === 0) return;
        e.preventDefault();
        close(valueRef.current);
      } else {
        e.preventDefault();
        close(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [request, close]);

  return (
    <DialogContext.Provider value={{ confirm, prompt }}>
      {children}
      {request && (
        <div
          className="modal-backdrop dialog-backdrop"
          onMouseDown={() => close(request.kind === "prompt" ? null : false)}
        >
          <div
            className="modal dialog-modal"
            role="dialog"
            aria-modal="true"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dialog-head">
              <span className={`dialog-icon${request.options.danger ? " danger" : ""}`}>
                {request.options.danger ? <AlertTriangle size={18} /> : <Info size={18} />}
              </span>
              <div>
                <h3>{request.options.title ?? (request.kind === "prompt" ? "请输入" : "请确认")}</h3>
                <p className="dialog-message">{request.options.message}</p>
              </div>
              <button className="icon-btn" onClick={() => close(request.kind === "prompt" ? null : false)}>
                <X size={15} />
              </button>
            </div>
            {request.kind === "prompt" && (
              <input
                ref={inputRef}
                className="input dialog-input"
                value={value}
                placeholder={(request.options as PromptOptions).placeholder ?? ""}
                onChange={(e) => setValue(e.target.value)}
              />
            )}
            <div className="dialog-actions">
              <button
                className="btn ghost"
                onClick={() => close(request.kind === "prompt" ? null : false)}
              >
                {request.options.cancelText ?? "取消"}
              </button>
              <button
                ref={confirmRef}
                className={`btn primary${request.options.danger ? " danger" : ""}`}
                onClick={() => close(request.kind === "prompt" ? value : true)}
                disabled={
                  request.kind === "prompt" &&
                  !(request.options as PromptOptions).allowEmpty &&
                  value.trim().length === 0
                }
              >
                {request.options.confirmText ?? (request.kind === "prompt" ? "确定" : "确认")}
              </button>
            </div>
          </div>
        </div>
      )}
    </DialogContext.Provider>
  );
}

export function useDialog(): DialogApi {
  const context = useContext(DialogContext);
  if (!context) throw new Error("useDialog must be used inside DialogProvider");
  return context;
}
