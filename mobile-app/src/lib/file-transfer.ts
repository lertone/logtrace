import { File, UploadType } from 'expo-file-system';
import type { CompanionApi } from './api';
import { base64ToBytes } from './artifacts';

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

function isDirectHost(base: string): boolean {
  const match = /^https?:\/\/([^/:?#]+)/i.exec(base.trim());
  if (!match) return false;
  const host = match[1].toLowerCase();
  if (host === '127.0.0.1' || host === 'localhost' || host === '::1') return true;
  if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true;
  return false;
}

function candidates(api: CompanionApi, hint?: string[]): string[] {
  const out: string[] = [];
  const push = (raw: string) => {
    const base = raw.trim().replace(/\/+$/, '');
    if (base && isDirectHost(base) && !out.includes(base)) out.push(base);
  };
  for (const base of hint ?? []) push(base);
  for (const base of [api.baseUrl, ...api.altUrls]) push(base);
  return out;
}

/** 直连地址需要在本机局域网内确实可达；不可达时不浪费上传时间，直接走中继回退。 */
async function reachableBases(api: CompanionApi, hint?: string[]): Promise<string[]> {
  const list = candidates(api, hint);
  if (list.length === 0) return [];
  const checks = await Promise.all(
    list.map(async (base) => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1400);
        const response = await fetch(`${base}/companion/v1/health`, {
          headers: { 'x-lt-device': api.deviceId },
          signal: controller.signal,
        });
        clearTimeout(timer);
        return response.ok ? base : '';
      } catch {
        return '';
      }
    }),
  );
  return checks.filter(Boolean);
}

/**
 * 上传手机文件到电脑：优先局域网直连原生流式上传（16 进制票据，不走 base64 / JS 加密），
 * 就像 LocalSend 一样直接走本机网络；不在同一 Wi-Fi 时回退到原来的端到端加密 JSON 通道。
 */
export async function uploadFileFromUri(
  api: CompanionApi,
  asset: { name: string; uri: string; size?: number },
): Promise<{ name: string; path: string }> {
  const name = asset.name || 'file';
  const file = new File(asset.uri);
  let size = asset.size;
  if (size == null) {
    try {
      size = file.exists ? file.size : undefined;
    } catch {
      size = undefined;
    }
  }
  if (size != null && size > MAX_UPLOAD_BYTES) {
    throw new Error(`${name} 超过 20MB，请在电脑端添加`);
  }
  try {
    const prep = await api.uploadPrepare(name, size ?? 0);
    // 当前走公网中继时说明局域网直连不可达：不再花 1.4 秒逐个探测私有地址，直接回退中继通道。
    const bases = isDirectHost(api.baseUrl) ? await reachableBases(api, prep.directUrls) : [];
    for (const base of bases) {
      try {
        const result = await file.upload(
          `${base}/companion/v1/upload/raw?ticket=${encodeURIComponent(prep.ticket)}`,
          {
            httpMethod: 'POST',
            uploadType: UploadType.BINARY_CONTENT,
            mimeType: 'application/octet-stream',
            headers: { 'Content-Type': 'application/octet-stream' },
          },
        );
        if (result.status >= 200 && result.status < 300) {
          try {
            const info = JSON.parse(result.body || '{}') as { path?: string; name?: string };
            if (info.path) {
              return { name: info.name || prep.name || name, path: info.path };
            }
          } catch {
            // 响应体解析失败时使用准备阶段返回的路径。
          }
          return { name: prep.name || name, path: prep.path };
        }
        break;
      } catch {
        // 换下一个可达的直连地址。
      }
    }
  } catch {
    // 旧版电脑或网络不可达：走加密回退。
  }
  const base64 = await file.base64();
  if (base64.length > 27_000_000) {
    throw new Error(`${name} 超过 20MB，请在电脑端添加`);
  }
  const info = await api.uploadFile(name, base64);
  return { name: info.name || name, path: info.path };
}

/**
 * 下载 Agent 产物到手机缓存：优先局域网直连原生下载（带进度）；
 * 不在同一 Wi-Fi 时回退旧的加密 base64 通道。
 */
export async function downloadArtifactToFile(
  api: CompanionApi,
  remotePath: string,
  destination: File,
  onProgress?: (fraction: number | null) => void,
): Promise<{ name: string }> {
  try {
    const prep = await api.filePrepare(remotePath);
    // 走中继时跳过局域网探测，下载不再先白等 1.4 秒超时。
    const bases = isDirectHost(api.baseUrl) ? await reachableBases(api, prep.directUrls) : [];
    for (const base of bases) {
      try {
        if (destination.exists) {
          try {
            destination.delete();
          } catch {
            // 覆盖失败时交给下载任务自己处理。
          }
        }
        const task = File.createDownloadTask(
          `${base}/companion/v1/file/raw?ticket=${encodeURIComponent(prep.ticket)}`,
          destination,
          {
            onProgress: ({ bytesWritten, totalBytes }) => {
              onProgress?.(
                totalBytes > 0 ? Math.min(1, bytesWritten / totalBytes) : null,
              );
            },
          },
        );
        const file = await task.downloadAsync();
        if (file && file.exists) return { name: prep.name };
      } catch {
        // 换下一个可达的直连地址。
      }
    }
  } catch {
    // 回退旧通道。
  }
  const info = await api.fileGet(remotePath);
  if (destination.exists) {
    try {
      destination.delete();
    } catch {
      // 忽略覆盖失败。
    }
  }
  destination.write(base64ToBytes(info.data));
  onProgress?.(1);
  return { name: info.name };
}
