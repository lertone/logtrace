import { Platform } from 'react-native';

export type ThemeMode = 'dark' | 'light';

export type ColorId =
  | 'graphite'
  | 'midnight'
  | 'ocean'
  | 'slate'
  | 'pine'
  | 'forest'
  | 'moss'
  | 'olive'
  | 'amber'
  | 'rust'
  | 'clay'
  | 'rose'
  | 'violet'
  | 'lilac';

export type ColorChoice = ColorId | 'custom';
export type FontId = 'theme' | 'system' | 'avenir' | 'charter';
export type SizeId = 'sm' | 'md' | 'lg' | 'xl';

export interface Appearance {
  color: ColorChoice;
  custom: string;
  mode: ThemeMode;
  font: FontId;
  size: SizeId;
}

export interface Palette {
  bg: string;
  bgElev: string;
  bgSidebar: string;
  surface: string;
  surface2: string;
  surface3: string;
  border: string;
  borderStrong: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  accentText: string;
  accentSoft: string;
  accentTint: string;
  accentLine: string;
  panelTint: string;
  navActive: string;
  ok: string;
  okSoft: string;
  warn: string;
  warnSoft: string;
  danger: string;
  dangerSoft: string;
  violet: string;
  violetSoft: string;
  info: string;
  infoSoft: string;
  overlay: string;
}

export interface ColorFamily {
  id: ColorId;
  name: string;
  hue: number;
  sat: number;
  font: 'system' | 'avenir' | 'charter';
}

/// 15 hue families + a custom picker, drawn as split dark/light circles.
export const COLOR_FAMILIES: ColorFamily[] = [
  { id: 'graphite', name: '石墨', hue: 220, sat: 8, font: 'system' },
  { id: 'midnight', name: '深海', hue: 222, sat: 46, font: 'avenir' },
  { id: 'ocean', name: '海蓝', hue: 204, sat: 55, font: 'avenir' },
  { id: 'slate', name: '青灰', hue: 210, sat: 16, font: 'avenir' },
  { id: 'pine', name: '松绿', hue: 162, sat: 38, font: 'avenir' },
  { id: 'forest', name: '森林', hue: 140, sat: 36, font: 'avenir' },
  { id: 'moss', name: '苔原', hue: 95, sat: 30, font: 'charter' },
  { id: 'olive', name: '橄榄', hue: 68, sat: 30, font: 'charter' },
  { id: 'amber', name: '暖砂', hue: 35, sat: 55, font: 'charter' },
  { id: 'rust', name: '赭石', hue: 22, sat: 52, font: 'charter' },
  { id: 'clay', name: '陶土', hue: 12, sat: 34, font: 'charter' },
  { id: 'rose', name: '樱雾', hue: 342, sat: 44, font: 'charter' },
  { id: 'violet', name: '紫罗兰', hue: 276, sat: 42, font: 'avenir' },
  { id: 'lilac', name: '紫丁香', hue: 264, sat: 34, font: 'avenir' },
];

export const DEFAULT_APPEARANCE: Appearance = {
  color: 'graphite',
  custom: '#3b82f6',
  mode: 'dark',
  font: 'theme',
  size: 'md',
};

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 22,
  pill: 999,
};

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 28,
};

export const monoFont = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});

export const FONT_OPTIONS: { id: FontId; name: string; desc: string }[] = [
  { id: 'theme', name: '跟随主题', desc: '随配色自动配对' },
  { id: 'system', name: '系统默认', desc: '默认无衬线' },
  { id: 'avenir', name: 'Avenir', desc: '几何无衬线' },
  { id: 'charter', name: 'Charter', desc: '书刊衬线' },
];

export const SIZE_OPTIONS: { id: SizeId; name: string; scale: number }[] = [
  { id: 'sm', name: '小', scale: 0.92 },
  { id: 'md', name: '标准', scale: 1 },
  { id: 'lg', name: '大', scale: 1.08 },
  { id: 'xl', name: '特大', scale: 1.16 },
];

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
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

function rgba(hex: string, alpha: number): string {
  const value = parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const raw = hex.replace('#', '');
  const full =
    raw.length === 3
      ? raw
          .split('')
          .map((c) => c + c)
          .join('')
      : raw.padEnd(6, '0').slice(0, 6);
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
  const raw = value.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(raw)) return null;
  const full =
    raw.length === 3
      ? raw
          .split('')
          .map((c) => c + c)
          .join('')
      : raw;
  return `#${full.toLowerCase()}`;
}

export function familyFor(color: ColorChoice, custom: string): ColorFamily {
  if (color === 'custom') {
    const { h, s } = hexToHsl(normalizeHex(custom) ?? '#3b82f6');
    return {
      id: 'graphite',
      name: '自定义',
      hue: h,
      sat: s,
      font: h >= 20 && h <= 100 ? 'charter' : 'avenir',
    };
  }
  return COLOR_FAMILIES.find((item) => item.id === color) ?? COLOR_FAMILIES[0];
}

export function buildPalette(family: ColorFamily, mode: ThemeMode): Palette {
  const { hue, sat } = family;
  const neutral = sat < 10;

  if (mode === 'dark') {
    const accent = neutral ? hsl(hue, 6, 96) : hsl(hue, Math.min(86, sat * 1.55), 68);
    // 高对比 + 高饱和：纯黑底 + 亮白正文，次要文字不再灰蒙蒙。
    const text = hsl(hue, sat * 0.08, 98);
    return {
      bg: hsl(hue, sat * 0.42, 3.2),
      bgElev: hsl(hue, sat * 0.48, 5.8),
      bgSidebar: hsl(hue, sat * 0.55, 6.8),
      surface: hsl(hue, sat * 0.52, 9.4),
      surface2: hsl(hue, sat * 0.58, 12.4),
      surface3: hsl(hue, sat * 0.64, 16.8),
      border: hsl(hue, sat * 0.7, 24),
      borderStrong: hsl(hue, sat * 0.78, 36),
      text,
      muted: hsl(hue, sat * 0.08, 82),
      faint: hsl(hue, sat * 0.08, 62),
      accent,
      accentText: neutral ? hsl(hue, 10, 6) : hsl(hue, Math.min(60, sat), 6),
      accentSoft: rgba(accent, 0.16),
      accentTint: rgba(accent, 0.09),
      accentLine: rgba(accent, 0.5),
      panelTint: hsl(hue, sat * 0.6, 6.6),
      navActive: hsl(hue, sat * 0.75, 18.5),
      ok: '#4ade80',
      okSoft: 'rgba(74,222,128,0.12)',
      warn: '#e0a33c',
      warnSoft: 'rgba(224,163,60,0.13)',
      danger: '#e56a5b',
      dangerSoft: 'rgba(229,106,91,0.13)',
      violet: '#a78bfa',
      violetSoft: 'rgba(167,139,250,0.12)',
      info: '#7dd3fc',
      infoSoft: 'rgba(125,211,252,0.11)',
      overlay: 'rgba(0,0,0,0.62)',
    };
  }

  const accent = neutral ? hsl(hue, 8, 8) : hsl(hue, Math.min(92, sat * 1.1), 36);
  return {
    bg: hsl(hue, sat * 0.55, 95.8),
    bgElev: '#ffffff',
    bgSidebar: hsl(hue, sat * 0.58, 93.6),
    surface: '#ffffff',
    surface2: hsl(hue, sat * 0.56, 96.2),
    surface3: hsl(hue, sat * 0.56, 90.2),
    border: hsl(hue, sat * 0.5, 82),
    borderStrong: hsl(hue, sat * 0.46, 64),
    text: hsl(hue, sat * 0.35, 5),
    muted: hsl(hue, sat * 0.25, 20),
    faint: hsl(hue, sat * 0.18, 36),
    accent,
    accentText: '#ffffff',
    accentSoft: rgba(accent, 0.11),
    accentTint: rgba(accent, 0.07),
    accentLine: rgba(accent, 0.45),
    panelTint: hsl(hue, sat * 0.58, 94.8),
    navActive: hsl(hue, sat * 0.72, 89),
    ok: '#178a4f',
    okSoft: 'rgba(23,138,79,0.1)',
    warn: '#a0660b',
    warnSoft: 'rgba(160,102,11,0.1)',
    danger: '#c23f32',
    dangerSoft: 'rgba(194,63,50,0.09)',
    violet: '#5b57c9',
    violetSoft: 'rgba(91,87,201,0.09)',
    info: '#4c5666',
    infoSoft: 'rgba(76,86,102,0.08)',
    overlay: 'rgba(15,20,28,0.36)',
  };
}

export function paletteForAppearance(appearance: Appearance): Palette {
  return buildPalette(familyFor(appearance.color, appearance.custom), appearance.mode);
}

/// Color pair drawn inside the circular swatch: a deep tint and a pastel tint,
/// so 15 hue families stay distinguishable at 32px.
export function swatchColors(family: ColorFamily): { dark: string; light: string } {
  return {
    dark: hsl(family.hue, Math.min(60, family.sat * 1.2), 27),
    light: hsl(family.hue, Math.min(60, family.sat * 0.95), 84),
  };
}

export function fontFamilyFor(
  appearance: Appearance,
  weight?: string | number,
): string | undefined {
  const family = familyFor(appearance.color, appearance.custom);
  const pick = appearance.font === 'theme' ? family.font : appearance.font;
  if (pick === 'avenir') {
    const numeric = typeof weight === 'string' ? Number(weight) : (weight ?? 400);
    return numeric >= 600 ? 'Poppins-SemiBold' : 'Poppins';
  }
  if (pick === 'charter') {
    return Platform.select({ ios: 'Charter', android: 'serif', default: 'serif' });
  }
  return Platform.select({ ios: 'System', android: 'sans-serif', default: 'sans-serif' });
}

export function fontScaleFor(id: SizeId): number {
  return SIZE_OPTIONS.find((item) => item.id === id)?.scale ?? 1;
}

export function normalizeAppearance(value: unknown): Appearance {
  const parsed = (value ?? {}) as Partial<Appearance>;
  return {
    color:
      parsed.color === 'custom' || COLOR_FAMILIES.some((item) => item.id === parsed.color)
        ? (parsed.color as ColorChoice)
        : DEFAULT_APPEARANCE.color,
    custom: normalizeHex(String(parsed.custom ?? '')) ?? DEFAULT_APPEARANCE.custom,
    mode: parsed.mode === 'light' ? 'light' : 'dark',
    font: FONT_OPTIONS.some((item) => item.id === parsed.font)
      ? (parsed.font as FontId)
      : DEFAULT_APPEARANCE.font,
    size: SIZE_OPTIONS.some((item) => item.id === parsed.size)
      ? (parsed.size as SizeId)
      : DEFAULT_APPEARANCE.size,
  };
}
