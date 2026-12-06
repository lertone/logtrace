export function fmtTokens(value: number): string {
  if (!value) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(Math.round(value));
}

export function fmtDuration(minutes: number): string {
  if (!minutes || minutes <= 0) return '—';
  const total = Math.round(minutes);
  if (total < 60) return `${total} 分`;
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours < 24) return rest ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `${days} 天 ${hours % 24} 小时`;
}

export function timeAgo(iso?: string): string {
  if (!iso) return '—';
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const diff = Date.now() - time;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return new Date(time).toLocaleDateString('zh-CN');
}

export function shortPath(path: string): string {
  if (!path) return '';
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.slice(-2).join('/');
}

export function initials(name: string): string {
  const clean = (name || '?').trim();
  if (!clean) return '?';
  return clean.slice(0, 2).toUpperCase();
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'open':
      return '未开始';
    case 'doing':
      return '进行中';
    case 'done':
      return '已完成';
    case 'failed':
      return '失败';
    case 'pending':
      return '待审批';
    case 'executed':
      return '已执行';
    case 'rejected':
      return '已拒绝';
    case 'split':
      return '待拆分';
    default:
      return status || '—';
  }
}
