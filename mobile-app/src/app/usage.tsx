import { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '../components/Text';
import { AgentBadge, Card, Chip, EmptyState, Loading, Screen, SectionTitle } from '../components/ui';
import { useApp } from '../lib/store';
import { radius, space, type Palette } from '../lib/theme';
import { prettySessionTitle, timeAgo } from '../lib/format';
import type { UsageLedger } from '../lib/types';

function compact(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

function fmtMinutes(minutes: number): string {
  if (!minutes || minutes <= 0) return '—';
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
}

const SOURCE_LABEL: Record<string, string> = {
  native: '本地日志实测',
  gateway: '网关实测',
  estimate: '文本粗估',
  unmetered: '未计量',
};

function sourceColor(id: string, palette: Palette): string {
  if (id === 'native') return palette.ok;
  if (id === 'gateway') return palette.info;
  if (id === 'estimate') return palette.warn;
  return palette.faint;
}

export default function UsageScreen() {
  const { snapshot, palette, syncing, refresh } = useApp();
  const ledger: UsageLedger | undefined = snapshot?.usageLedger;
  const daily = useMemo(() => (ledger?.daily ?? []).slice(-30), [ledger]);
  const dailyMax = useMemo(() => Math.max(1, ...daily.map((row) => row.tokens)), [daily]);

  if (!snapshot) return <Loading label="正在同步用量…" />;

  if (!ledger || (ledger.totalTokens === 0 && ledger.totalSessions === 0 && ledger.totalCalls === 0)) {
    return (
      <Screen scroll={false} refreshing={syncing} onRefresh={() => refresh()}>
        <EmptyState
          title="还没有用量数据"
          hint="在电脑上跑一次 Agent 对话或让请求经过本地网关后，这里会汇总各来源的 token 与耗时。"
          icon="stats-chart-outline"
        />
      </Screen>
    );
  }

  return (
    <Screen scroll={false} refreshing={syncing} onRefresh={() => refresh()}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingTop: 10, paddingBottom: 36, gap: 14 }}
        showsVerticalScrollIndicator={false}
      >
        <Card style={{ gap: 8 }}>
          <Text style={{ color: palette.faint, fontSize: 9.5, fontWeight: '700', letterSpacing: 1.2 }}>
            TOKEN 总量（实测 + 估算）
          </Text>
          <Text style={{ color: palette.text, fontSize: 34, fontWeight: '800', letterSpacing: -1 }}>
            {compact(ledger.totalTokens)}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            <Legend color={sourceColor('native', palette)} label={`实测 ${compact(ledger.observedTokens)}`} palette={palette} />
            <Legend color={sourceColor('estimate', palette)} label={`估算 ${compact(ledger.estimatedTokens)}`} palette={palette} />
            <Legend color={sourceColor('unmetered', palette)} label={`未计量会话 ${ledger.unmeteredSessions}`} palette={palette} />
          </View>
          <Text style={{ color: palette.faint, fontSize: 10.5, lineHeight: 16 }}>
            输入 {compact(ledger.inputTokens)} · 输出 {compact(ledger.outputTokens)} · 缓存读{' '}
            {compact(ledger.cacheReadTokens)} · 缓存写 {compact(ledger.cacheWriteTokens)}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
            <MiniStat icon="time-outline" value={fmtMinutes(ledger.activeMinutes)} label="会话活跃时长" palette={palette} />
            <MiniStat icon="pulse-outline" value={`${ledger.totalCalls}`} label="模型调用" palette={palette} />
            <MiniStat icon="chatbubbles-outline" value={`${ledger.totalSessions}`} label="本地会话" palette={palette} />
            <MiniStat
              icon="speedometer-outline"
              value={fmtMinutes(Math.round(ledger.gatewayLatencyMs / 60000))}
              label="网关耗时"
              palette={palette}
            />
          </View>
        </Card>

        <SectionTitle title="数据来源" icon="layers-outline" hint="点开桌面端可筛选，这里按来源摊开" />
        <View style={{ gap: 8 }}>
          {ledger.sources.map((source) => {
            const color = sourceColor(source.id, palette);
            return (
              <Card key={source.id} style={{ padding: 12, gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
                  <Text style={{ color: palette.text, fontSize: 13, fontWeight: '700', flex: 1 }}>
                    {source.label}
                  </Text>
                  <Text style={{ color: palette.text, fontSize: 15, fontWeight: '800' }}>
                    {compact(source.tokens)}
                  </Text>
                </View>
                <Text style={{ color: palette.muted, fontSize: 10.5 }}>
