import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import type { ComponentProps } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Btn, Card, Chip, Divider, Screen } from '../../components/ui';
import { timeAgo } from '../../lib/format';
import { useApp } from '../../lib/store';
import { radius, space } from '../../lib/theme';

export default function MeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {
    snapshot,
    session,
    palette,
    mode,
    toggleTheme,
    online,
    syncing,
    lastSync,
    refresh,
    disconnect,
    activeUrl,
  } = useApp();

  const currentUrl = activeUrl || session?.baseUrl || '';

  const maskedToken = session ? '已保存在安全存储' : '未配对';

  const confirmDisconnect = () => {
    Alert.alert(
      '退回登录界面',
      '手机将删除本地保存的服务器地址和配对密钥，并返回连接页面。电脑端数据不受影响，已配对设备可在桌面单独移除。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '退回登录',
          style: 'destructive',
          onPress: async () => {
            await disconnect();
            router.replace('/pair');
          },
        },
      ],
    );
  };

  return (
    <Screen refreshing={syncing} onRefresh={() => refresh()}>
      <View style={{ paddingTop: insets.top + 14 }}>
        <Text style={[styles.eyebrow, { color: palette.muted }]}>ACCOUNT</Text>
        <Text style={[styles.title, { color: palette.text }]}>我的</Text>
        <Text style={[styles.subtitle, { color: palette.muted }]}>
          连接、主题与人设/技能入口
        </Text>

        <Card style={{ marginTop: 18, gap: 10 }}>
          <View style={styles.row}>
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>桌面工作台</Text>
              <Text style={[styles.mono, { color: palette.muted }]} numberOfLines={1}>
                {currentUrl || '未连接'}
              </Text>
            </View>
            <Chip
              label={online ? '在线' : '离线'}
              tone={online ? 'ok' : 'danger'}
              icon={online ? 'radio-outline' : 'cloud-offline-outline'}
            />
          </View>
          <Divider />
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>配对令牌</Text>
            <Text style={[styles.v, { color: palette.text }]}>{maskedToken}</Text>
          </View>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>连接方式</Text>
            <Text style={[styles.v, { color: palette.text }]}>{linkKind(currentUrl)}</Text>
          </View>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>备用地址</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              {session?.altUrls?.length ? `${session.altUrls.length} 个（组网/中转）` : '无'}
            </Text>
          </View>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>上次同步</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              {lastSync ? timeAgo(new Date(lastSync).toISOString()) : '—'}
            </Text>
          </View>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>网关接管</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              {snapshot?.gatewayHijack?.enabled
                ? `已接管 ${snapshot.gatewayHijack.entries} 处`
                : '未开启'}
            </Text>
          </View>
          <Btn
            title={syncing ? '同步中…' : '立即同步'}
            icon="sync-outline"
            variant="ghost"
            onPress={() => refresh()}
            disabled={syncing}
            style={{ marginTop: 4 }}
          />
        </Card>

        <Card style={{ marginTop: 12, gap: 12 }}>
          <Text style={[styles.cardTitle, { color: palette.text }]}>外观</Text>
          <View style={styles.themeRow}>
            {(['dark', 'light'] as const).map((item) => {
              const active = mode === item;
              return (
                <Pressable
                  key={item}
                  onPress={() => {
                    if (!active) toggleTheme();
                  }}
                  style={[
                    styles.themeOption,
                    {
                      backgroundColor: active ? palette.accent : palette.surface2,
                      borderColor: active ? palette.accent : palette.border,
                    },
                  ]}
                >
                  <Ionicons
                    name={item === 'dark' ? 'moon-outline' : 'sunny-outline'}
                    size={15}
                    color={active ? palette.accentText : palette.muted}
                  />
                  <Text
                    style={{
                      color: active ? palette.accentText : palette.muted,
                      fontSize: 12,
                      fontWeight: '600',
                    }}
                  >
                    {item === 'dark' ? '暗色' : '浅色'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={[styles.hint, { color: palette.faint }]}>
            与 PC 端同一套颜色 token；浅色主题跟随朋友版界面。
          </Text>
        </Card>

        <Text style={[styles.group, { color: palette.text }]}>扩展</Text>
        <Card style={{ padding: 0 }}>
          <MenuRow
            icon="sparkles-outline"
            title="人设与记忆"
            hint="查看人设池、分配 Agent、编辑记忆文件"
            onPress={() => router.push('/personas')}
          />
          <Divider />
          <MenuRow
            icon="construct-outline"
            title="技能"
            hint="查看、编辑并分配给 Agent"
            onPress={() => router.push('/skills')}
          />
          <Divider />
          <MenuRow
            icon="document-text-outline"
            title="账本"
            hint="最近的记录与通知"
            onPress={() => router.push('/ledger')}
          />
        </Card>

        <Text style={[styles.group, { color: palette.text }]}>设置</Text>
        <Card style={{ padding: 0 }}>
          <MenuRow
            icon="settings-outline"
            title="设置"
            hint="连接、外观、通知与关于"
            onPress={() => router.push('/settings')}
          />
        </Card>

        <Text style={[styles.group, { color: palette.text }]}>工作台数据</Text>
        <View style={styles.dataGrid}>
          <DataCell label="项目" value={String(snapshot?.stats.totalProjects ?? 0)} />
          <DataCell label="记录" value={String(snapshot?.stats.totalEntries ?? 0)} />
          <DataCell label="已装 Agent" value={String(snapshot?.stats.installedAgents ?? 0)} />
          <DataCell label="待审批" value={String(snapshot?.stats.pendingProposals ?? 0)} />
        </View>

        <Btn
          title="退回登录界面"
          variant="danger"
          icon="log-out-outline"
          onPress={confirmDisconnect}
          style={{ marginTop: 22 }}
        />
        <Text style={[styles.hint, { color: palette.faint, textAlign: 'center', marginTop: 8 }]}>
          会清除本机配对并返回连接页；重新扫码即可再次登录。
        </Text>

        <Text style={[styles.footer, { color: palette.faint }]}>
          Log Trace Mobile {Constants.expoConfig?.version ?? '—'}
          {Constants.nativeBuildVersion ? ` (${Constants.nativeBuildVersion})` : ''} · 数据经你的服务器转发，账本与密钥留在电脑
        </Text>
      </View>
    </Screen>
  );
}

function linkKind(url: string): string {
  if (!url) return '未连接';
  const host = url
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .split(':')[0];
  if (host === '127.0.0.1' || host === 'localhost') return 'USB / 本机回环';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return '局域网直连';
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) {
    return '组网直连（Tailscale/WireGuard）';
  }
  return url.startsWith('https://') ? '公网中转（HTTPS）' : '公网中转';
}

function MenuRow({
  icon,
  title,
  hint,
  onPress,
}: {
  icon: ComponentProps<typeof Ionicons>['name'];
  title: string;
  hint: string;
  onPress: () => void;
}) {
  const { palette } = useApp();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.menu, pressed && { opacity: 0.75 }]}>
      <View style={[styles.menuIcon, { backgroundColor: palette.surface2 }]}>
        <Ionicons name={icon} size={17} color={palette.text} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.menuTitle, { color: palette.text }]}>{title}</Text>
        <Text style={[styles.menuHint, { color: palette.faint }]} numberOfLines={1}>
          {hint}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={15} color={palette.faint} />
    </Pressable>
  );
}

function DataCell({ label, value }: { label: string; value: string }) {
  const { palette } = useApp();
  return (
    <View style={[styles.dataCell, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      <Text style={[styles.dataValue, { color: palette.text }]}>{value}</Text>
      <Text style={[styles.dataLabel, { color: palette.faint }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  eyebrow: { fontSize: 9.5, letterSpacing: 1.6, fontWeight: '700' },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.8, marginTop: 4 },
  subtitle: { fontSize: 12, marginTop: 5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  cardTitle: { fontSize: 14.5, fontWeight: '700' },
  mono: { fontSize: 11.5 },
  kv: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  k: { fontSize: 11.5 },
  v: { fontSize: 12, fontWeight: '500', flexShrink: 1, textAlign: 'right' },
  themeRow: { flexDirection: 'row', gap: 8 },
  themeOption: {
    flex: 1,
    height: 42,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
  },
  hint: { fontSize: 10.5, lineHeight: 15 },
  group: { fontSize: 15, fontWeight: '700', marginTop: space.xl, marginBottom: 9 },
  menu: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 14 },
  menuIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  menuTitle: { fontSize: 13.5, fontWeight: '600' },
  menuHint: { fontSize: 10.5 },
  dataGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  dataCell: {
    width: '48%',
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 3,
  },
  dataValue: { fontSize: 19, fontWeight: '700' },
  dataLabel: { fontSize: 10.5 },
  footer: { fontSize: 10, textAlign: 'center', marginTop: 20, lineHeight: 16 },
});
