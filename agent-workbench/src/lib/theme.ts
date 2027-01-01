import { emit } from "@tauri-apps/api/event";

export type ThemeMode = "dark" | "light";

export type ColorId =
  | "graphite"
  | "midnight"
  | "ocean"
  | "slate"
  | "pine"
  | "forest"
  | "moss"
  | "olive"
  | "amber"
  | "rust"
  | "clay"
  | "rose"
  | "violet"
  | "lilac";

export type ColorChoice = ColorId | "custom";
export type FontId = "theme" | "system" | "avenir" | "charter";

export interface Appearance {
  color: ColorChoice;
  /// #rrggbb, only used when color === "custom".
  custom: string;
  mode: ThemeMode;
  font: FontId;
}

export interface ColorFamily {
  id: ColorId;
  name: string;
  hue: number;
  /// Base saturation of the hue family. Values below 10 read as neutral.
  sat: number;
  /// Recommended typeface when the font is "theme".
  font: "system" | "avenir" | "charter";
}

/// 15 hue families + a custom picker, drawn as split dark/light circles.
export const COLOR_FAMILIES: ColorFamily[] = [
  { id: "graphite", name: "石墨", hue: 220, sat: 8, font: "system" },
  { id: "midnight", name: "深海", hue: 222, sat: 46, font: "avenir" },
  { id: "ocean", name: "海蓝", hue: 204, sat: 55, font: "avenir" },
  { id: "slate", name: "青灰", hue: 210, sat: 16, font: "avenir" },
  { id: "pine", name: "松绿", hue: 162, sat: 38, font: "avenir" },
  { id: "forest", name: "森林", hue: 140, sat: 36, font: "avenir" },
  { id: "moss", name: "苔原", hue: 95, sat: 30, font: "charter" },
  { id: "olive", name: "橄榄", hue: 68, sat: 30, font: "charter" },
  { id: "amber", name: "暖砂", hue: 35, sat: 55, font: "charter" },
  { id: "rust", name: "赭石", hue: 22, sat: 52, font: "charter" },
  { id: "clay", name: "陶土", hue: 12, sat: 34, font: "charter" },
  { id: "rose", name: "樱雾", hue: 342, sat: 44, font: "charter" },
  { id: "violet", name: "紫罗兰", hue: 276, sat: 42, font: "avenir" },
  { id: "lilac", name: "紫丁香", hue: 264, sat: 34, font: "avenir" },
];

export const FONT_OPTIONS: { id: FontId; name: string; desc: string }[] = [
  { id: "theme", name: "跟随主题", desc: "随配色自动配对" },
  { id: "system", name: "系统默认", desc: "Segoe UI · 清晰" },
  { id: "avenir", name: "Avenir", desc: "几何无衬线" },
  { id: "charter", name: "Charter", desc: "书刊衬线" },
];

const STORAGE_KEY = "logtrace.appearance.v2";
const PREVIOUS_KEY = "logtrace.appearance";
const LEGACY_KEY = "logtrace.theme";

const DEFAULT_APPEARANCE: Appearance = {
  color: "graphite",
  custom: "#3b82f6",
  mode: "dark",
  font: "theme",
};

export const THEME_EVENT = "logtrace:theme-changed";
export const TAURI_THEME_EVENT = "logtrace-theme-changed";

/* ---------- color math ---------- */

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function hsl(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const light = clamp(l, 0, 100) / 100;
  const a = sat * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    const v = light - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * v)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

function rgba(hex: string, alpha: number): string {
  const value = parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const raw = hex.replace("#", "");
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw.padEnd(6, "0").slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: l * 100 };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return { h: h * 360, s: s * 100, l: l * 100 };
}

export function normalizeHex(value: string): string | null {
  const raw = value.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(raw)) return null;
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw;
  return `#${full.toLowerCase()}`;
}

/* ---------- palettes ---------- */

export interface Palette {
  [token: string]: string;
}

export function familyFor(color: ColorChoice, custom: string): ColorFamily {
  if (color === "custom") {
    const { h, s } = hexToHsl(normalizeHex(custom) ?? "#3b82f6");
    return {
      id: "graphite",
      name: "自定义",
      hue: h,
      sat: s,
      font: h >= 20 && h <= 100 ? "charter" : "avenir",
    };
  }
  return COLOR_FAMILIES.find((item) => item.id === color) ?? COLOR_FAMILIES[0];
}

export function buildPalette(family: ColorFamily, mode: ThemeMode): Palette {
  const { hue, sat } = family;
  const neutral = sat < 10;

  if (mode === "dark") {
    // 高对比 + 高饱和：纯黑底、亮白正文与更清晰的边框，避免灰蒙蒙。
    const accent = neutral ? hsl(hue, 6, 96) : hsl(hue, Math.min(86, sat * 1.55), 68);
    const accentStrong = neutral
      ? hsl(hue, 5, 80)
      : hsl(hue + 28, Math.min(86, sat * 1.5), 70);
    const accentText = neutral ? hsl(hue, 10, 6) : hsl(hue, Math.min(60, sat), 6);
    const text = hsl(hue, sat * 0.08, 98);
    return {
      bg: hsl(hue, sat * 0.42, 3.2),
      "bg-elev": hsl(hue, sat * 0.48, 5.8),
      "bg-sidebar": hsl(hue, sat * 0.55, 6.8),
      surface: hsl(hue, sat * 0.52, 9.4),
      "surface-2": hsl(hue, sat * 0.58, 12.4),
      "surface-3": hsl(hue, sat * 0.64, 16.8),
      border: hsl(hue, sat * 0.7, 24),
      "border-strong": hsl(hue, sat * 0.78, 36),
      text,
      "text-2": hsl(hue, sat * 0.08, 82),
      "text-3": hsl(hue, sat * 0.08, 62),
      accent,
      "accent-2": accentStrong,
      "accent-contrast": accentText,
      "accent-soft": rgba(accent, 0.12),
      "accent-tint": rgba(accent, 0.08),
      "accent-line": rgba(accent, 0.6),
      "panel-tint": hsl(hue, sat * 0.6, 5.2),
      "nav-active": hsl(hue, sat * 0.8, 19),
      glow: rgba(accent, 0.24),
      ok: "#4ade80",
      "ok-soft": "rgba(74, 222, 128, 0.12)",
      warn: "#e0a33c",
      "warn-soft": "rgba(224, 163, 60, 0.13)",
      danger: "#e56a5b",
      "danger-soft": "rgba(229, 106, 91, 0.13)",
      violet: "#a78bfa",
      "violet-soft": "rgba(167, 139, 250, 0.12)",
      info: "#7dd3fc",
      "info-soft": "rgba(125, 211, 252, 0.11)",
      "scroll-thumb": rgba(text, 0.18),
      "scroll-thumb-hover": rgba(text, 0.3),
      selection: rgba(accent, 0.22),
    };
  }

  const accent = neutral ? hsl(hue, 8, 8) : hsl(hue, Math.min(92, sat * 1.1), 36);
  const accentStrong = neutral ? hsl(hue, 8, 18) : hsl(hue + 16, Math.min(92, sat * 1.1), 42);
  return {
    bg: hsl(hue, sat * 0.55, 95.8),
    "bg-elev": "#ffffff",
    "bg-sidebar": hsl(hue, sat * 0.58, 93.6),
    surface: "#ffffff",
    "surface-2": hsl(hue, sat * 0.56, 96.2),
    "surface-3": hsl(hue, sat * 0.56, 90.2),
    border: hsl(hue, sat * 0.5, 82),
    "border-strong": hsl(hue, sat * 0.46, 64),
    text: hsl(hue, sat * 0.35, 5),
    "text-2": hsl(hue, sat * 0.25, 20),
    "text-3": hsl(hue, sat * 0.18, 36),
    accent,
    "accent-2": accentStrong,
    "accent-contrast": "#ffffff",
    "accent-soft": rgba(accent, 0.10),
    "accent-tint": rgba(accent, 0.07),
    "accent-line": rgba(accent, 0.55),
    "panel-tint": hsl(hue, sat * 0.58, 94.8),
    "nav-active": hsl(hue, sat * 0.72, 88.5),
    glow: rgba(accent, 0.16),
    ok: "#178a4f",
    "ok-soft": "rgba(23, 138, 79, 0.1)",
    warn: "#a0660b",
    "warn-soft": "rgba(160, 102, 11, 0.1)",
    danger: "#c23f32",
    "danger-soft": "rgba(194, 63, 50, 0.09)",
    violet: "#5b57c9",
    "violet-soft": "rgba(91, 87, 201, 0.09)",
    info: "#4c5666",
    "info-soft": "rgba(76, 86, 102, 0.08)",
    "scroll-thumb": rgba(hsl(hue, sat * 0.45, 9), 0.18),
    "scroll-thumb-hover": rgba(hsl(hue, sat * 0.45, 9), 0.3),
    selection: rgba(accent, 0.18),
  };
}

/* ---------- fonts ---------- */

/// Color pair drawn inside the circular swatch: a deep tint and a pastel tint,
/// so 15 hue families stay distinguishable at 38px.
export function swatchColors(family: ColorFamily): { dark: string; light: string } {
  return {
    dark: hsl(family.hue, Math.min(60, family.sat * 1.2), 27),
    light: hsl(family.hue, Math.min(60, family.sat * 0.95), 84),
  };
}

export function fontStackFor(appearance: Appearance): string {
  const family = familyFor(appearance.color, appearance.custom);
  const pick =
    appearance.font === "theme" ? family.font : appearance.font;
  if (pick === "avenir") {
    return '"Avenir Next", Avenir, Poppins, "Century Gothic", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
  }
  if (pick === "charter") {
    return 'Charter, "Bitstream Charter", Georgia, "Songti SC", SimSun, "Noto Serif SC", serif';
  }
  return '"Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
}

/* ---------- persistence ---------- */

export function readAppearance(): Appearance {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) return normalizeAppearance(JSON.parse(raw));
    const previous = window.localStorage.getItem(PREVIOUS_KEY);
    if (previous) {
      const parsed = JSON.parse(previous) as {
        theme?: string;
        font?: string;
      };
      const mode: ThemeMode = parsed.theme === "paper" || parsed.theme === "blossom" || parsed.theme === "jade" ? "light" : "dark";
      const colorMap: Record<string, ColorId> = {
        graphite: "graphite",
        midnight: "midnight",
        moss: "moss",
        ember: "amber",
        paper: "graphite",
        blossom: "rose",
        jade: "pine",
      };
      return {
        color: colorMap[parsed.theme ?? ""] ?? "graphite",
        custom: DEFAULT_APPEARANCE.custom,
        mode,
        font: "theme",
      };
    }
    if (window.localStorage.getItem(LEGACY_KEY) === "light") {
      return { ...DEFAULT_APPEARANCE, mode: "light" };
    }
  } catch {
    // 存储不可用时使用默认外观。
  }
  return DEFAULT_APPEARANCE;
}

export function normalizeAppearance(value: unknown): Appearance {
  const parsed = (value ?? {}) as Partial<Appearance>;
  const color =
    parsed.color === "custom" ||
    COLOR_FAMILIES.some((item) => item.id === parsed.color)
      ? (parsed.color as ColorChoice)
      : DEFAULT_APPEARANCE.color;
  return {
    color,
    custom: normalizeHex(String(parsed.custom ?? "")) ?? DEFAULT_APPEARANCE.custom,
    mode: parsed.mode === "light" ? "light" : "dark",
    font: FONT_OPTIONS.some((item) => item.id === parsed.font)
      ? (parsed.font as FontId)
      : DEFAULT_APPEARANCE.font,
  };
}

export function applyAppearance(appearance: Appearance) {
  const root = document.documentElement;
  const family = familyFor(appearance.color, appearance.custom);
  const palette = buildPalette(family, appearance.mode);
  for (const [token, value] of Object.entries(palette)) {
    root.style.setProperty(`--${token}`, value);
  }
  root.style.setProperty("--font", fontStackFor(appearance));
  root.dataset.theme = appearance.mode;
  root.dataset.color = appearance.color;
  root.dataset.font = appearance.font;
  root.style.colorScheme = appearance.mode;
}

export function saveAppearance(appearance: Appearance) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(appearance));
  } catch {
    // 存储不可用时，本次会话仍然切换外观。
  }
  applyAppearance(appearance);
  window.dispatchEvent(new CustomEvent(THEME_EVENT));
  // 桌面组件是独立窗口，用 Tauri 事件同步外观。
  void emit(TAURI_THEME_EVENT, appearance).catch(() => {});
}

/** 标题栏只关心深色 / 浅色。 */
export function readTheme(): ThemeMode {
  return readAppearance().mode;
}

/** 滚动条只在滚动时出现；类名由全局滚动监听添加。 */
export function installScrollbarAutoHide() {
  const timers = new WeakMap<Element, number>();
  const onScroll = (event: Event) => {
    const raw = event.target;
    const target =
      raw instanceof Element
        ? raw
        : document.documentElement;
    const existing = timers.get(target);
    if (existing) window.clearTimeout(existing);
    target.classList.add("is-scrolling");
    timers.set(
      target,
      window.setTimeout(() => {
        target.classList.remove("is-scrolling");
        timers.delete(target);
      }, 650),
    );
  };
  document.addEventListener("scroll", onScroll, true);
  return () => document.removeEventListener("scroll", onScroll, true);
}
