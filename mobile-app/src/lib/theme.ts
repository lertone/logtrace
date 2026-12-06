import { Platform } from 'react-native';

export type ThemeMode = 'dark' | 'light';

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

export const dark: Palette = {
  bg: '#0d0d0d',
  bgElev: '#131313',
  bgSidebar: '#151515',
  surface: '#1b1b1b',
  surface2: '#202020',
  surface3: '#262626',
  border: '#2b2b2b',
  borderStrong: '#3a3a3a',
  text: '#ededed',
  muted: '#9a9a9a',
  faint: '#6b6b6b',
  accent: '#e6e6e6',
  accentText: '#111111',
  accentSoft: 'rgba(230,230,230,0.08)',
  ok: '#4ade80',
  okSoft: 'rgba(74,222,128,0.12)',
  warn: '#e0a33c',
  warnSoft: 'rgba(224,163,60,0.13)',
  danger: '#e56a5b',
  dangerSoft: 'rgba(229,106,91,0.13)',
  violet: '#c2c2c2',
  violetSoft: 'rgba(194,194,194,0.09)',
  info: '#a8a8a8',
  infoSoft: 'rgba(168,168,168,0.09)',
  overlay: 'rgba(0,0,0,0.62)',
};

export const light: Palette = {
  bg: '#f3f5f8',
  bgElev: '#ffffff',
  bgSidebar: '#eceef3',
  surface: '#ffffff',
  surface2: '#f4f5f8',
  surface3: '#e9ebf0',
  border: '#dfe2e8',
  borderStrong: '#c6ccd6',
  text: '#191c22',
  muted: '#667085',
  faint: '#98a2b3',
  accent: '#20242b',
  accentText: '#ffffff',
  accentSoft: 'rgba(32,36,43,0.07)',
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
  overlay: 'rgba(16,20,28,0.36)',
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

export function paletteFor(mode: ThemeMode): Palette {
  return mode === 'light' ? light : dark;
}
