import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

export function SelectMenu({
  value,
  options,
  onChange,
  placeholder,
  title,
  width,
  disabled,
}: {
  value: string;
  options: { value: string; label: string; title?: string }[];
  onChange: (value: string) => void;
  placeholder?: string;
  title?: string;
  width?: number | string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [scrolling, setScrolling] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => () => window.clearTimeout(hideTimer.current), []);

  const current = options.find((option) => option.value === value);

  return (
    <div className="agent-select" style={width ? { width } : undefined} ref={boxRef}>
      <button
        type="button"
        className={`agent-select-trigger${open ? " open" : ""}`}
        onClick={() => !disabled && setOpen((v) => !v)}
        title={title}
        disabled={disabled}
      >
        <span>{current ? current.label : placeholder || "请选择"}</span>
        <ChevronDown size={14} className={`agent-select-caret${open ? " open" : ""}`} />
      </button>
      {open && (
        <div
          className={`agent-select-menu${scrolling ? " scrolling" : ""}`}
          onScroll={() => {
            setScrolling(true);
            window.clearTimeout(hideTimer.current);
            hideTimer.current = window.setTimeout(() => setScrolling(false), 700);
          }}
        >
          {options.map((option) => (
            <button
              type="button"
              key={option.value}
              className={`agent-option${value === option.value ? " selected" : ""}`}
              title={option.title}
              onClick={() => {
                onChange(option.value);
                setOpen(false);
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}