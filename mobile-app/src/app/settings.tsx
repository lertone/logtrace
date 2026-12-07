import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Btn, Card, Chip, Divider, Screen } from '../components/ui';
import { timeAgo } from '../lib/format';
import { useApp } from '../lib/store';
import { radius } from '../lib/theme';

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

export default function SettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { palette, mode, toggleTheme, session, activeUrl, lastSync, disconnect } = useApp();
  const currentUrl = activeUrl || session?.baseUrl || '';

  const confirmDisconnect = () => {
    Alert.alert(
      '退回登录界面',
      '手机将删除本地保存的服务器地址和配对密钥，并返回连接页面。电脑端数据不受影响。',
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
    <Screen>
      <View style={{ paddingTop: 12 }}>
        <Card style={{ gap: 12 }}>
          <Text style={[styles.cardTitle, { color: palette.text }]}>连接</Text>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>服务器</Text>
            <Text style={[styles.v, { color: palette.text }]} numberOfLines={1}>
              {currentUrl || '未连接'}
            </Text>
          </View>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>方式</Text>
            <Text style={[styles.v, { color: palette.text }]}>{linkKind(currentUrl)}</Text>
          </View>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>备用地址</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              {session?.altUrls?.length ? `${session.altUrls.length} 个` : '无'}
            </Text>
          </View>
          {session?.altUrls?.length ? (
            <View style={{ gap: 3 }}>
              {session.altUrls.map((url) => (
                <Text
                  key={url}
                  style={{ color: palette.faint, fontSize: 10, textAlign: 'right' }}
                  numberOfLines={1}
                >
                  {url}
                </Text>
              ))}
            </View>
          ) : null}
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>上次同步</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              {lastSync ? timeAgo(new Date(lastSync).toISOString()) : '—'}
            </Text>
          </View>
          <Divider />
          <Text style={[styles.hint, { color: palette.faint }]}>
            请求会签名并加密；中转服务器只能看到密文。
          </Text>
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
        </Card>

        <Card style={{ marginTop: 12, gap: 8 }}>
          <View style={styles.kv}>
            <Text style={[styles.cardTitle, { color: palette.text }]}>通知</Text>
            <Chip label="只读" tone="muted" />
          </View>
          <Text style={[styles.hint, { color: palette.faint }]}>
            通知页显示待审批、待办执行完成、提交结果与安全事件；审批需要你确认后才会在电脑上执行。
          </Text>
        </Card>

        <Card style={{ marginTop: 12, gap: 8 }}>
          <Text style={[styles.cardTitle, { color: palette.text }]}>关于</Text>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>版本</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              Mobile {Constants.expoConfig?.version ?? '—'}
              {Constants.nativeBuildVersion ? ` (${Constants.nativeBuildVersion})` : ''}
            </Text>
          </View>
          <Text style={[styles.hint, { color: palette.faint }]}>
            账本、密钥和人设都留在电脑；手机只读取同步快照。
          </Text>
        </Card>

        <Btn
          title="退回登录界面"
          variant="danger"
          icon="log-out-outline"
          onPress={confirmDisconnect}
          style={{ marginTop: 22 }}
        />
        <Text style={{ color: palette.faint, fontSize: 10, textAlign: 'center', marginTop: 8 }}>
          会清除本机配对并返回连接页。
        </Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  cardTitle: { fontSize: 14.5, fontWeight: '700' },
  kv: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  k: { fontSize: 11.5 },
  v: { fontSize: 12, fontWeight: '500', flexShrink: 1, textAlign: 'right', maxWidth: '72%' },
  hint: { fontSize: 10.5, lineHeight: 16 },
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
});
