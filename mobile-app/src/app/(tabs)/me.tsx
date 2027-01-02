import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useState, type ComponentProps } from 'react';
import { Alert, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Text } from '../../components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Btn, Card, Chip, Divider, Screen, Sheet, useToast } from '../../components/ui';
import { ConversationsButton } from '../../components/ConversationsDrawer';
import {
  useActions,
  useActiveHostId,
  useAppSelector,
  useHosts,
  usePalette,
  useStats,
  type HostProfile,
} from '../../lib/store';
import { radius, space } from '../../lib/theme';

export default function MeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const palette = usePalette();
  const online = useAppSelector((state) => state.sync.online);
  const hosts = useHosts();
  const activeHostId = useActiveHostId();
  const stats = useStats();
  const { refresh, switchHost, updateHost, removeHost } = useActions();
  const { show } = useToast();
  const [editing, setEditing] = useState<HostProfile | null>(null);
  const [address, setAddress] = useState('');
  const [hostName, setHostName] = useState('');

  const switchTo = async (id: string) => {
    try {
      await switchHost(id);
      show('已切换电脑', 'ok');
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const saveAddress = async () => {
    if (!editing) return;
    try {
      await updateHost(editing.id, {
        baseUrl: address,
        name: hostName.trim() || undefined,
      });
      setEditing(null);
      show('已保存，正在重连', 'ok');
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), 'error');
    }
  };

  const confirmRemove = (host: HostProfile, label: string) => {
    Alert.alert('删除这台电脑', `从列表移除「${label}」？电脑上的数据不受影响。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => void removeHost(host.id),
      },
    ]);
  };

  return (
    <Screen onRefresh={() => refresh()}>
      <View style={{ paddingTop: insets.top + 14 }}>
        <View style={styles.titleRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.eyebrow, { color: palette.muted }]}>ACCOUNT</Text>
            <Text style={[styles.title, { color: palette.text }]}>我的</Text>
          </View>
          <ConversationsButton />
        </View>
        <View style={styles.statusRow}>
          <Chip
            label={online ? '桌面在线' : '离线'}
            tone={online ? 'ok' : 'danger'}
            icon={online ? 'radio-outline' : 'cloud-offline-outline'}
          />
          <Text style={[styles.statusHint, { color: palette.faint }]}>
            连接与外观都在设置里
          </Text>
        </View>

        <Text style={[styles.group, { color: palette.text }]}>电脑</Text>
        <Card style={{ padding: 0 }}>
          {hosts.map((host, index) => {
            const active = host.id === activeHostId;
            const label =
              host.name || host.baseUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '');
            return (
              <View key={host.id}>
                {index > 0 ? <Divider /> : null}
                <Pressable
                  onPress={() => void switchTo(host.id)}
                  style={({ pressed }) => [styles.hostRow, pressed && { opacity: 0.75 }]}
                >
                  <View
                    style={[
                      styles.menuIcon,
                      { backgroundColor: active ? palette.accentSoft : palette.surface2 },
                    ]}
                  >
                    <Ionicons
                      name="laptop-outline"
                      size={17}
                      color={active ? palette.accent : palette.text}
                    />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text
                      style={[styles.menuTitle, { color: palette.text }]}
                      numberOfLines={1}
                    >
                      {label}
                    </Text>
                    <Text
                      style={[styles.menuHint, { color: palette.faint }]}
                      numberOfLines={1}
                    >
                      {host.baseUrl.replace(/^https?:\/\//, '')}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() => {
                      setEditing(host);
                      setAddress(host.baseUrl);
                      setHostName(host.name ?? '');
                    }}
                    hitSlop={8}
                    style={{ padding: 4 }}
                  >
                    <Ionicons name="pencil-outline" size={14} color={palette.faint} />
                  </Pressable>
                  <Pressable
                    onPress={() => confirmRemove(host, label)}
                    hitSlop={8}
                    style={{ padding: 4 }}
                  >
                    <Ionicons name="trash-outline" size={14} color={palette.faint} />
                  </Pressable>
                  <Chip label={active ? '当前' : '切换'} tone={active ? 'ok' : 'muted'} />
                </Pressable>
              </View>
            );
          })}
          {hosts.length > 0 ? <Divider /> : null}
          <MenuRow
            icon="add-circle-outline"
            title="连接新的电脑"
            hint="扫描另一台电脑的配对二维码"
            onPress={() => router.push('/pair')}
          />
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
            icon="chatbubbles-outline"
            title="Agent 对话"
            hint="续聊 19 种 CLI：Claude / Codex / OpenCode / 豆包 / MiniMax / Qoder / Gemini / Qwen 等"
            onPress={() => router.push('/chat')}
          />
          <Divider />
          <MenuRow
            icon="document-text-outline"
            title="账本"
            hint="最近的记录与通知"
            onPress={() => router.push('/ledger')}
          />
          <Divider />
          <MenuRow
            icon="stats-chart-outline"
            title="Token 与耗时"
            hint="各 Agent、模型、项目与对话的消耗（实测 / 估算 / 未计量）"
            onPress={() => router.push('/usage')}
          />
        </Card>

        <Text style={[styles.group, { color: palette.text }]}>设置</Text>
        <Card style={{ padding: 0 }}>
          <MenuRow
            icon="settings-outline"
            title="设置"
            hint="连接方式、配色与字体、关于"
            onPress={() => router.push('/settings')}
          />
        </Card>

        <Text style={[styles.group, { color: palette.text }]}>工作台数据</Text>
        <View style={styles.dataGrid}>
          <DataCell label="项目" value={String(stats.totalProjects)} />
          <DataCell label="记录" value={String(stats.totalEntries)} />
          <DataCell label="已装 Agent" value={String(stats.installedAgents)} />
          <DataCell label="待审批" value={String(stats.pendingProposals)} />
        </View>

        <Text style={[styles.footer, { color: palette.faint }]}>
          Log Trace Mobile {Constants.expoConfig?.version ?? '—'}
          {Constants.nativeBuildVersion ? ` (${Constants.nativeBuildVersion})` : ''}
          {'\n'}账本、密钥与人设都留在电脑
        </Text>

        {editing ? (
        <Sheet visible={!!editing} onClose={() => setEditing(null)} title="电脑信息">
          <Text style={{ color: palette.muted, fontSize: 11.5, lineHeight: 17 }}>
            名称只影响这台手机上的显示，可以改成好认的名字。
          </Text>
          <TextInput
            value={hostName}
            onChangeText={setHostName}
            placeholder="例如 办公室电脑"
            placeholderTextColor={palette.faint}
            style={{
              marginTop: 8,
              marginBottom: 6,
              borderRadius: radius.md,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: palette.border,
              backgroundColor: palette.surface2,
              color: palette.text,
              paddingHorizontal: 12,
              paddingVertical: 10,
              fontSize: 13,
            }}
          />
          <Text style={{ color: palette.muted, fontSize: 11.5, lineHeight: 17 }}>
            换网络后电脑 IP 可能变化，改这里就能重连，不用重新扫码。中继 / 组网地址和备用地址在
            「设置 → 连接」里改。
          </Text>
          <TextInput
            value={address}
            onChangeText={setAddress}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="例如 http://192.168.1.10:8789"
            placeholderTextColor={palette.faint}
            style={{
              marginTop: 8,
              marginBottom: 12,
              borderRadius: radius.md,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: palette.border,
              backgroundColor: palette.surface2,
              color: palette.text,
              paddingHorizontal: 12,
              paddingVertical: 10,
              fontSize: 13,
            }}
          />
          <Btn title="保存" onPress={() => void saveAddress()} disabled={!address.trim()} />
        </Sheet>
        ) : null}
      </View>
    </Screen>
  );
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
  const palette = usePalette();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.menu, pressed && { opacity: 0.75 }]}
    >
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
  const palette = usePalette();
  return (
    <View style={[styles.dataCell, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      <Text style={[styles.dataValue, { color: palette.text }]}>{value}</Text>
      <Text style={[styles.dataLabel, { color: palette.faint }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  eyebrow: { fontSize: 9.5, letterSpacing: 1.6, fontWeight: '700' },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.8, marginTop: 4 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  statusHint: { fontSize: 10.5 },
  group: { fontSize: 15, fontWeight: '700', marginTop: space.xl, marginBottom: 9 },
  menu: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 14 },
  hostRow: { flexDirection: 'row', alignItems: 'center', gap: 11, padding: 14 },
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
  footer: { fontSize: 10, textAlign: 'center', marginTop: 22, lineHeight: 16 },
});
