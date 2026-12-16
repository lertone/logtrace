import Constants from 'expo-constants';
import { File, Paths } from 'expo-file-system';
import * as LegacyFileSystem from 'expo-file-system/legacy';
import * as IntentLauncher from 'expo-intent-launcher';

export interface UpdateInfo {
  version: string;
  versionCode?: number;
  apkUrl: string;
  sha256?: string;
  size?: number;
  publishedAt?: string;
  notes: string[];
  currentVersion: string;
}

interface RawManifest {
  version?: string;
  versionCode?: number;
  apk?: string;
  sha256?: string;
  size?: number;
  publishedAt?: string;
  notes?: string[] | string;
  // GitHub Release 的 latest.json 形态（桌面更新清单），作为备用来源。
  asset?: string;
}

/// 官方公共中继同源的静态更新目录；也可以通过已配对电脑的 https 地址推导。
const OFFICIAL_MANIFEST_URLS = ['https://139.196.193.188:8443/app/mobile-latest.json'];

export function currentAppVersion(): string {
  return Constants.expoConfig?.version ?? '0.0.0';
}

export function compareVersions(a: string, b: string): number {
  const parse = (value: string) =>
    value
      .replace(/^v/i, '')
      .split(/[.-]/)
      .map((part) => Number.parseInt(part.replace(/\D/g, ''), 10) || 0);
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const x = left[index] ?? 0;
    const y = right[index] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function originOf(raw: string): string | null {
  const match = raw.match(/^(https:\/\/[^/?#]+)/i);
  return match ? match[1] : null;
}

function resolveUrl(base: string, relative: string): string {
  if (/^https?:\/\//i.test(relative)) return relative;
  const origin = originOf(base);
  if (!origin) return relative;
  if (relative.startsWith('/')) return `${origin}${relative}`;
  return `${base.slice(0, base.lastIndexOf('/') + 1)}${relative}`;
}

export function manifestCandidatesFromSession(
  baseUrl: string | undefined,
  altUrls: string[] = [],
): string[] {
  const urls: string[] = [];
  for (const raw of [baseUrl, ...altUrls]) {
    if (!raw) continue;
    try {
      const parsedOrigin = originOf(raw);
      if (parsedOrigin) urls.push(`${parsedOrigin}/app/mobile-latest.json`);
    } catch {
      // 忽略格式不正确的备用地址。
    }
  }
  return Array.from(new Set(urls));
}

async function fetchJson(url: string, timeoutMs = 8000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { 'Cache-Control': 'no-cache' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function notesOf(raw: RawManifest['notes']): string[] {
  if (Array.isArray(raw)) return raw.filter((line): line is string => typeof line === 'string');
  if (typeof raw === 'string') {
    return raw
      .split('\n')
      .map((line) => line.replace(/^[-*]\s*/, '').trim())
      .filter(Boolean)
      .slice(0, 6);
  }
  return [];
}

async function fetchManifestFrom(url: string): Promise<RawManifest | null> {
  try {
    const data = (await fetchJson(url)) as RawManifest | null;
    if (data && typeof data.version === 'string' && typeof data.apk === 'string') {
      return data;
    }
    // 兼容 GitHub Release 的桌面 latest.json（没有 apk 字段时用约定资产名拼出地址）。
    if (
      data &&
      typeof data.version === 'string' &&
      typeof data.asset === 'string' &&
      !data.apk
    ) {
      return {
        ...data,
        apk: `https://github.com/lertone/logtrace/releases/download/v${data.version}/LogTrace-${data.version}-arm64.apk`,
      };
    }
  } catch {
    // 尝试下一个候选地址。
  }
  return null;
}

async function fetchGithubFallback(): Promise<RawManifest | null> {
  try {
    const data = (await fetchJson(
      'https://api.github.com/repos/lertone/logtrace/releases/latest',
    )) as
      | {
          tag_name?: string;
          published_at?: string;
          body?: string;
          assets?: { name?: string; browser_download_url?: string; size?: number }[];
        }
      | null;
    if (!data?.tag_name) return null;
    const version = data.tag_name.replace(/^v/i, '');
    const asset = (data.assets ?? []).find((item) =>
      String(item.name || '').endsWith('-arm64.apk'),
    );
    if (!asset?.browser_download_url) return null;
    return {
      version,
      apk: asset.browser_download_url,
      size: asset.size,
      publishedAt: data.published_at,
      notes: notesOf(data.body ?? ''),
    };
  } catch {
    return null;
  }
}

export async function checkForUpdate(extraManifestUrls: string[] = []): Promise<UpdateInfo | null> {
  const candidates = Array.from(new Set([...extraManifestUrls, ...OFFICIAL_MANIFEST_URLS]));
  const currentVersion = currentAppVersion();
  let manifestUrl = '';
  let manifest: RawManifest | null = null;
  // 先找比当前新的清单；服务器清单暂时没更新时继续往后试，而不是直接当成「已是最新」。
  for (const url of candidates) {
    const data = await fetchManifestFrom(url);
    if (data && data.version && compareVersions(data.version, currentVersion) > 0) {
      manifest = data;
      manifestUrl = url;
      break;
    }
  }
  if (!manifest) {
    const fallback = await fetchGithubFallback();
    if (fallback && fallback.version && compareVersions(fallback.version, currentVersion) > 0) {
      manifest = fallback;
      manifestUrl = 'https://github.com/lertone/logtrace/releases/latest';
    }
  }
  if (!manifest || !manifest.version) return null;
  const version = manifest.version.replace(/^v/i, '').trim();
  const currentVersion = currentAppVersion();
  if (compareVersions(version, currentVersion) <= 0) return null;
  let apkUrl = '';
  if (manifest.apk) {
    try {
      apkUrl = resolveUrl(manifestUrl, manifest.apk);
    } catch {
      apkUrl = '';
    }
  }
  if (!apkUrl) return null;
  return {
    version,
    versionCode: manifest.versionCode,
    apkUrl,
    sha256: manifest.sha256,
    size: manifest.size,
    publishedAt: manifest.publishedAt,
    notes: notesOf(manifest.notes),
    currentVersion,
  };
}

export async function downloadAndInstallApk(
  update: UpdateInfo,
  onProgress?: (fraction: number | null, bytes: number, total: number) => void,
): Promise<void> {
  if (!/^https:\/\//i.test(update.apkUrl)) {
    throw new Error('更新地址必须使用 HTTPS');
  }
  const fileName = `LogTrace-${update.version}-arm64.apk`;
  const destination = new File(Paths.cache, fileName);
  if (destination.exists) {
    try {
      destination.delete();
    } catch {
      // 旧安装包删不掉时由 idempotent 覆盖。
    }
  }
  const task = File.createDownloadTask(update.apkUrl, destination, {
    onProgress: ({ bytesWritten, totalBytes }) => {
      onProgress?.(
        totalBytes > 0 ? Math.min(1, bytesWritten / totalBytes) : null,
        bytesWritten,
        totalBytes,
      );
    },
  });
  const file = await task.downloadAsync();
  if (!file || !file.exists) throw new Error('下载失败，请检查网络后重试');
  if (update.size && file.size && Math.abs(file.size - update.size) > 2048) {
    throw new Error('安装包大小不一致，请重试');
  }
  const contentUri = await LegacyFileSystem.getContentUriAsync(file.uri);
  await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
    data: contentUri,
    type: 'application/vnd.android.package-archive',
    flags: 1,
  });
}
