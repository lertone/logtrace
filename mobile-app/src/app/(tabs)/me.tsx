import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import type { ComponentProps } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Card, Chip, Divider, Screen } from '../../components/ui';
import { useApp } from '../../lib/store';
import { radius, space } from '../../lib/theme';

export default function MeScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { snapshot, palette, online, syncing, refresh } = useApp();

  return (
    <Screen refreshing={syncing} onRefresh={() => refresh()}>
      <View style={{ paddingTop: insets.top + 14 }}>
        <Text style={[styles.eyebrow, { color: palette.muted }]}>ACCOUNT</Text>
        <Text style={[styles.title, { color: palette.text }]}>我的</Text>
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
            hint="连接方式、配色与字体、关于"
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

        <Text style={[styles.footer, { color: palette.faint }]}>
          Log Trace Mobile {Constants.expoConfig?.version ?? '—'}
          {Constants.nativeBuildVersion ? ` (${Constants.nativeBuildVersion})` : ''}
          {'\n'}账本、密钥与人设都留在电脑
        </Text>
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
  const { palette } = useApp();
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
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 },
  statusHint: { fontSize: 10.5 },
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
  footer: { fontSize: 10, textAlign: 'center', marginTop: 22, lineHeight: 16 },
});
