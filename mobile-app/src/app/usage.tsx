import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Circle, Line, Polyline, Text as SvgText } from 'react-native-svg';
import { Text } from '../components/Text';
import {
  AgentBadge,
  Card,
  Chip,
  EmptyState,
  Loading,
  Screen,
  SectionTitle,
} from '../components/ui';
import { useActions, useApi, useAppSelector, usePalette } from '../lib/store';
import { radius, type Palette } from '../lib/theme';
import { prettySessionTitle, timeAgo } from '../lib/format';
import { readUsageCache, readUsageCacheSync, writeUsageCache, type UsageCacheEntry } from '../lib/usage-cache';
import type {
  UsageAgentRow,
  UsageCallRow,
  UsageDayRow,
  UsageLedger,
  UsageModelRow,
  UsageProjectRow,
  UsageSessionRow,
  UsageSourceRow,
} from '../lib/types';

/** 把某个模型的稀疏按天数据对齐到账本的日期轴（没有消耗的日期补 0）。 */
function modelSeries(model: UsageModelRow, days: UsageDayRow[]): number[] {
  const map = new Map((model.daily ?? []).map((day) => [day.date, day.tokens]));
  return days.map((day) => map.get(day.date) ?? 0);
}

const CHART_COLORS = [
  '#5ea0ff',
  '#7ee787',
  '#e3b341',
  '#ff7b72',
  '#c297ff',
  '#56d4dd',
  '#f0883e',
  '#db61a2',
];

/** 模型行里的小折线：不占额外高度，只显示近期走势。 */
function Sparkline({ values, color }: { values: number[]; color: string }) {
  const width = 62;
  const height = 22;
  const points = useMemo(() => {
    if (values.length === 0) return '';
    const max = Math.max(1, ...values);
    const step = values.length > 1 ? width / (values.length - 1) : width;
    return values
      .map((value, index) => `${(index * step).toFixed(1)},${(height - 2 - (value / max) * (height - 4)).toFixed(1)}`)
      .join(' ');
  }, [values]);
  if (!points) return null;
  return (
    <Svg width={width} height={height} style={{ overflow: 'visible' }}>
      <Polyline points={points} fill="none" stroke={color} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
    </Svg>
  );
}

/** 全屏折线统计图：所有模型按天 token 走势，可切换 7 / 30 / 60 天。 */
function UsageChartModal({
  visible,
  models,
  days,
  rangeDays,
  onRange,
  onClose,
  palette,
}: {
  visible: boolean;
  models: UsageModelRow[];
  days: UsageDayRow[];
  rangeDays: number;
  onRange: (days: number) => void;
  onClose: () => void;
  palette: Palette;
}) {
  const top = models.slice(0, 8);
  const series = top.map((model, index) => ({
    model,
    color: CHART_COLORS[index % CHART_COLORS.length],
    values: modelSeries(model, days),
  }));
  const W = 320;
  const H = 220;
  const PAD = { left: 36, right: 10, top: 12, bottom: 24 };
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const max = Math.max(1, ...series.flatMap((item) => item.values));
  const stepX = days.length > 1 ? innerW / (days.length - 1) : 0;
  const xFor = (index: number) => PAD.left + index * stepX;
  const yFor = (value: number) => PAD.top + innerH - (value / max) * innerH;
  const labelEvery = Math.max(1, Math.ceil(days.length / 5));
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: palette.bg, paddingTop: 46 }}>
        <View style={styles.chartHead}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: palette.text, fontSize: 17, fontWeight: '800' }}>模型消耗趋势</Text>
            <Text style={{ color: palette.faint, fontSize: 11, marginTop: 2 }}>
              按天汇总 · 含项目与 Agent 对话的全部实测用量
            </Text>
          </View>
          <Pressable onPress={onClose} hitSlop={10} style={[styles.chartClose, { borderColor: palette.border }]}>
            <Ionicons name="close" size={18} color={palette.text} />
          </Pressable>
        </View>
        <View style={{ flexDirection: 'row', gap: 6, paddingHorizontal: 16, marginBottom: 10 }}>
          {[7, 30, 60].map((value) => (
            <Pressable
              key={value}
              onPress={() => onRange(value)}
              style={[
                styles.chartRange,
                {
                  borderColor: rangeDays === value ? palette.accent : palette.border,
                  backgroundColor: rangeDays === value ? palette.accentSoft : palette.surface2,
                },
              ]}
            >
              <Text style={{ color: rangeDays === value ? palette.accent : palette.muted, fontSize: 11, fontWeight: '700' }}>
                {value} 天
              </Text>
            </Pressable>
          ))}
        </View>
        {series.length === 0 ? (
          <EmptyState title="暂无模型用量" hint="跑一次对话后再来看折线图。" icon="analytics-outline" />
        ) : (
          <>
            <View style={[styles.chartCard, { borderColor: palette.border, backgroundColor: palette.surface }]}>
              <Svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet">
                {[0, 0.5, 1].map((tick) => {
                  const y = PAD.top + innerH - tick * innerH;
                  return (
                    <Line key={tick} x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke={palette.border} strokeWidth={1} />
                  );
                })}
                {[0, 0.5, 1].map((tick) => (
                  <SvgText
                    key={`y-${tick}`}
                    x={PAD.left - 4}
                    y={PAD.top + innerH - tick * innerH + 4}
                    fontSize="8"
                    fill={palette.faint}
                    textAnchor="end"
                  >
                    {compact(Math.round(max * tick))}
                  </SvgText>
                ))}
                {days.map((day, index) =>
                  index % labelEvery === 0 || index === days.length - 1 ? (
                    <SvgText
                      key={day.date}
                      x={xFor(index)}
                      y={H - 8}
                      fontSize="8"
                      fill={palette.faint}
                      textAnchor="middle"
                    >
                      {day.date.slice(5)}
                    </SvgText>
                  ) : null,
                )}
                {series.map((item) => (
                  <Polyline
                    key={`${item.model.model}-${item.model.provider}`}
                    points={item.values
                      .map((value, index) => `${xFor(index).toFixed(1)},${yFor(value).toFixed(1)}`)
                      .join(' ')}
                    fill="none"
                    stroke={item.color}
                    strokeWidth={2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                ))}
                {series.map((item) => (
                  <Circle
                    key={`dot-${item.model.model}-${item.model.provider}`}
                    cx={xFor(item.values.length - 1)}
                    cy={yFor(item.values[item.values.length - 1] ?? 0)}
                    r={2.6}
                    fill={item.color}
                  />
                ))}
              </Svg>
            </View>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 8 }}>
              {series.map((item) => (
                <View key={`${item.model.model}-${item.model.provider}`} style={styles.chartLegendRow}>
                  <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: item.color }} />
                  <Text style={{ color: palette.text, fontSize: 12.5, fontWeight: '700', flex: 1 }} numberOfLines={1}>
                    {item.model.model}
                  </Text>
                  <Text style={{ color: palette.faint, fontSize: 10.5 }} numberOfLines={1}>
                    {item.model.provider || '未知来源'}
                  </Text>
                  <Text style={{ color: palette.text, fontSize: 12.5, fontWeight: '800', marginLeft: 8 }}>
                    {compact(item.model.tokens)}
                  </Text>
                </View>
              ))}
            </ScrollView>
          </>
        )}
      </View>
    </Modal>
  );
}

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

type UsageRow =
  | { key: string; type: 'summary'; ledger: UsageLedger }
  | { key: string; type: 'section'; title: string; icon: keyof typeof Ionicons.glyphMap; hint?: string; chart?: boolean }
  | { key: string; type: 'source'; source: UsageSourceRow }
  | { key: string; type: 'trend'; daily: UsageDayRow[]; dailyMax: number }
  | { key: string; type: 'agent'; agent: UsageAgentRow }
  | { key: string; type: 'model'; model: UsageModelRow; values: number[] }
  | { key: string; type: 'project'; project: UsageProjectRow }
  | { key: string; type: 'session'; session: UsageSessionRow }
  | { key: string; type: 'recent'; call: UsageCallRow; index: number }
  | { key: string; type: 'note' };

function buildRows(ledger: UsageLedger | undefined, daily: UsageDayRow[], dailyMax: number): UsageRow[] {
  if (!ledger) return [];
  const rows: UsageRow[] = [];
  rows.push({ key: 'summary', type: 'summary', ledger });
  rows.push({ key: 'sec-source', type: 'section', title: '数据来源', icon: 'layers-outline', hint: '点开桌面端可筛选，这里按来源摊开' });
  for (const source of ledger.sources) rows.push({ key: `source-${source.id}`, type: 'source', source });
  rows.push({ key: 'sec-trend', type: 'section', title: '近 30 天趋势', icon: 'bar-chart-outline', hint: '绿色实测，橙色估算' });
  rows.push({ key: 'trend', type: 'trend', daily, dailyMax });
  rows.push({ key: 'sec-agent', type: 'section', title: '按 Agent', icon: 'hardware-chip-outline', hint: `${ledger.agents.length} 个 Agent` });
  for (const agent of ledger.agents) rows.push({ key: `agent-${agent.agentId}-${agent.agent}`, type: 'agent', agent });
  rows.push({ key: 'sec-model', type: 'section', title: '按模型', icon: 'cube-outline', hint: `${ledger.models.length} 个模型`, chart: ledger.models.length > 0 });
  for (const model of ledger.models) rows.push({ key: `model-${model.model}-${model.provider}`, type: 'model', model, values: modelSeries(model, daily) });
  rows.push({ key: 'sec-project', type: 'section', title: '按项目', icon: 'folder-open-outline', hint: `${ledger.projects.length} 个项目` });
  for (const project of ledger.projects.slice(0, 10)) rows.push({ key: `project-${project.project}`, type: 'project', project });
  rows.push({ key: 'sec-session', type: 'section', title: '按会话', icon: 'chatbubble-ellipses-outline', hint: '按 Token 排序，最多显示 30 条' });
  for (const session of ledger.sessions.slice(0, 30)) rows.push({ key: `session-${session.agentId}-${session.sessionId}`, type: 'session', session });
  rows.push({ key: 'sec-recent', type: 'section', title: '最近调用', icon: 'list-outline', hint: `${ledger.recent.length} 条` });
  ledger.recent.slice(0, 20).forEach((call, index) => rows.push({ key: `recent-${call.timestamp}-${index}`, type: 'recent', call, index }));
  rows.push({ key: 'note', type: 'note' });
  return rows;
}

export default function UsageScreen() {
  const palette = usePalette();
  const api = useApi();
  const { refresh } = useActions();
  const syncing = useAppSelector((state) => state.sync.syncing);
  const snapshotLedger = useAppSelector((state) => state.snapshot?.usageLedger);
  const [entry, setEntry] = useState<UsageCacheEntry | null>(() => readUsageCacheSync());
  const [loading, setLoading] = useState(() => readUsageCacheSync() === null);
  const [rangeDays, setRangeDays] = useState(30);
  const [chartOpen, setChartOpen] = useState(false);
  const entryRef = useRef(entry);
  entryRef.current = entry;

  const load = useCallback(
    async (force = false) => {
      if (!api) {
        setLoading(false);
        return;
      }
      try {
        // 带上本地版本号：账本没变时服务端返回 204，不用重新下载解密整份账本。
        const result = await api.usage(force ? undefined : entryRef.current?.version || undefined);
        if (result?.ledger) {
          const next = { version: result.version, ledger: result.ledger, savedAt: Date.now() };
          setEntry(next);
          void writeUsageCache(next);
        }
      } catch {
        // 旧版桌面端没有独立用量接口或当前离线：保留本地缓存，必要时退回快照里的 usageLedger。
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!readUsageCacheSync()) {
        const cached = await readUsageCache();
        if (alive && cached) {
          setEntry(cached);
          setLoading(false);
        }
      }
      if (alive) await load(false);
    })();
    return () => {
      alive = false;
    };
  }, [load]);

  const ledger = entry?.ledger ?? snapshotLedger;
  const daily = useMemo(() => (ledger?.daily ?? []).slice(-rangeDays), [ledger, rangeDays]);
  const dailyMax = useMemo(() => Math.max(1, ...daily.map((row) => row.tokens)), [daily]);
  const rows = useMemo(() => buildRows(ledger, daily, dailyMax), [ledger, daily, dailyMax]);
  const onOpenChart = useCallback(() => setChartOpen(true), []);
  const renderRow = useCallback(
    ({ item }: { item: UsageRow }) => <UsageRowView row={item} onOpenChart={onOpenChart} />,
    [onOpenChart],
  );
  const onRefresh = useCallback(() => {
    void refresh();
    void load(true);
  }, [load, refresh]);

  if (loading && !ledger) return <Loading label="正在同步用量…" />;

  if (!ledger || (ledger.totalTokens === 0 && ledger.totalSessions === 0 && ledger.totalCalls === 0)) {
    return (
      <Screen scroll={false}>
        <EmptyState
          title="还没有用量数据"
          hint="在电脑上跑一次 Agent 对话或让请求经过本地网关后，这里会汇总各来源的 token 与耗时。"
          icon="stats-chart-outline"
        />
      </Screen>
    );
  }

  return (
    <Screen scroll={false}>
      <FlatList
        data={rows}
        keyExtractor={(item) => item.key}
        renderItem={renderRow}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        windowSize={5}
        refreshControl={
          <RefreshControl
            refreshing={Boolean(syncing)}
            onRefresh={onRefresh}
            tintColor={palette.muted}
            colors={[palette.accent]}
          />
        }
      />
      {chartOpen ? (
        <UsageChartModal
          visible={chartOpen}
          models={ledger.models}
          days={daily}
          rangeDays={rangeDays}
          onRange={setRangeDays}
          onClose={() => setChartOpen(false)}
          palette={palette}
        />
      ) : null}
    </Screen>
  );
}

const UsageRowView = memo(function UsageRowView({
  row,
  onOpenChart,
}: {
  row: UsageRow;
  onOpenChart: () => void;
}) {
  const palette = usePalette();
  switch (row.type) {
    case 'summary': {
      const { ledger } = row;
      return (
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
      );
    }
    case 'section':
      return (
        <SectionTitle
          title={row.title}
          icon={row.icon}
          hint={row.hint}
          action={
            row.chart ? (
              <Pressable
                onPress={onOpenChart}
                hitSlop={8}
                style={[styles.chartToggle, { borderColor: palette.accentLine, backgroundColor: palette.accentSoft }]}
                accessibilityLabel="展开全屏折线统计图"
              >
                <Ionicons name="analytics-outline" size={13} color={palette.accent} />
                <Text style={{ color: palette.accent, fontSize: 10.5, fontWeight: '700' }}>折线图</Text>
              </Pressable>
            ) : undefined
          }
        />
      );
    case 'source': {
      const { source } = row;
      const color = sourceColor(source.id, palette);
      return (
        <Card style={{ padding: 12, gap: 4 }}>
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
            {source.sessions > 0 ? `${source.sessions} 个会话 · ` : ''}
            {source.calls} 次调用
          </Text>
          <Text style={{ color: palette.faint, fontSize: 10, lineHeight: 15 }}>{source.note}</Text>
        </Card>
      );
    }
    case 'trend': {
      const { daily, dailyMax } = row;
      return (
        <Card style={{ padding: 12 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 110 }}>
            {daily.map((day) => {
              const height = Math.max(2, Math.round((day.tokens / dailyMax) * 100));
              const observedRatio = day.tokens > 0 ? day.observedTokens / day.tokens : 1;
              return (
                <View key={day.date} style={{ flex: 1, height: '100%', justifyContent: 'flex-end' }}>
                  <View
                    style={{
                      height: `${height}%`,
                      minHeight: 2,
                      borderRadius: 3,
                      backgroundColor: palette.ok,
                      overflow: 'hidden',
                      justifyContent: 'flex-end',
                    }}
                  >
                    <View
                      style={{
                        height: `${Math.max(0, (1 - observedRatio) * 100)}%`,
                        backgroundColor: palette.warn,
                      }}
                    />
                  </View>
                </View>
              );
            })}
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
            <Text style={{ color: palette.faint, fontSize: 9.5 }}>{daily[0]?.date?.slice(5) ?? ''}</Text>
            <Text style={{ color: palette.faint, fontSize: 9.5 }}>
              {daily[daily.length - 1]?.date?.slice(5) ?? ''}
            </Text>
          </View>
        </Card>

        <SectionTitle title="按 Agent" icon="hardware-chip-outline" hint={`${ledger.agents.length} 个 Agent`} />
        <Card style={{ padding: 0 }}>
          {ledger.agents.map((agent, index) => (
            <View
              key={`${agent.agentId}-${agent.agent}`}
              style={[
                styles.row,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
              ]}
            >
              <AgentBadge id={agent.agentId || agent.agent} name={agent.agent} size={28} />
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ color: palette.text, fontSize: 13, fontWeight: '700' }} numberOfLines={1}>
                  {agent.agent}
                </Text>
                <Text style={{ color: palette.faint, fontSize: 10 }} numberOfLines={1}>
                  {agent.sessions} 个会话 · {agent.calls} 次调用 · {fmtMinutes(agent.minutes)}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                  {agent.sources.map((source) => (
                    <View
                      key={source}
                      style={[
                        styles.tag,
                        { borderColor: `${sourceColor(source, palette)}55`, backgroundColor: `${sourceColor(source, palette)}18` },
                      ]}
                    >
                      <Text style={{ color: sourceColor(source, palette), fontSize: 8.5, fontWeight: '700' }}>
                        {SOURCE_LABEL[source] ?? source}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 2 }}>
                <Text style={{ color: palette.text, fontSize: 15, fontWeight: '800' }}>
                  {compact(agent.tokens)}
                </Text>
                {agent.estimatedTokens > 0 ? (
                  <Text style={{ color: palette.warn, fontSize: 9 }}>
                    估算 {compact(agent.estimatedTokens)}
                  </Text>
                ) : (
                  <Text style={{ color: palette.ok, fontSize: 9 }}>实测</Text>
                )}
              </View>
            </View>
          ))}
        </Card>

        <SectionTitle
          title="按模型"
          icon="cube-outline"
          hint={`${ledger.models.length} 个模型`}
          action={
            ledger.models.length > 0 ? (
              <Pressable
                onPress={() => setChartOpen(true)}
                hitSlop={8}
                style={[styles.chartToggle, { borderColor: palette.accentLine, backgroundColor: palette.accentSoft }]}
                accessibilityLabel="展开全屏折线统计图"
              >
                <Ionicons name="analytics-outline" size={13} color={palette.accent} />
                <Text style={{ color: palette.accent, fontSize: 10.5, fontWeight: '700' }}>折线图</Text>
              </Pressable>
            ) : null
          }
        />
        <Card style={{ padding: 0 }}>
          {ledger.models.map((model, index) => (
            <View
              key={`${model.model}-${model.provider}`}
              style={[
                styles.row,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
              ]}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: palette.text, fontSize: 12.5, fontWeight: '700' }} numberOfLines={1}>
                  {model.model}
                </Text>
                <Text style={{ color: palette.faint, fontSize: 10 }} numberOfLines={1}>
                  {model.provider || '未知来源'} · {model.agents.join('、') || '—'}
                </Text>
                <Text style={{ color: palette.faint, fontSize: 9.5 }}>
                  输入 {compact(model.inputTokens)} / 输出 {compact(model.outputTokens)} · {model.calls} 次
                </Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Sparkline values={modelSeries(model, daily)} color={palette.accent} />
                <Text style={{ color: palette.text, fontSize: 14, fontWeight: '800' }}>
                  {compact(model.tokens)}
                </Text>
              </View>
            </View>
          ))}
        </Card>

        <SectionTitle title="按项目" icon="folder-open-outline" hint={`${ledger.projects.length} 个项目`} />
        <View style={{ gap: 8 }}>
          {ledger.projects.slice(0, 10).map((project) => (
            <Card key={project.project} style={{ padding: 12, gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ color: palette.text, fontSize: 13, fontWeight: '700', flex: 1 }} numberOfLines={1}>
                  {project.project}
                </Text>
                <Text style={{ color: palette.text, fontSize: 15, fontWeight: '800' }}>
                  {compact(project.tokens)}
                </Text>
              </View>
              <Text style={{ color: palette.faint, fontSize: 10 }}>
                {project.sessions} 个会话
                {project.unmeteredSessions > 0 ? `（${project.unmeteredSessions} 个未计量）` : ''} ·{' '}
                {fmtMinutes(project.minutes)} · 最近 {project.lastAt ? timeAgo(project.lastAt) : '—'}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                {project.agents.slice(0, 6).map((agent) => (
                  <View
                    key={agent.agent}
                    style={[styles.agentPill, { borderColor: palette.border, backgroundColor: palette.surface2 }]}
                  >
                    <AgentBadge id={agent.agentId || agent.agent} name={agent.agent} size={15} />
                    <Text style={{ color: palette.muted, fontSize: 9.5 }} numberOfLines={1}>
                      {agent.agent}
                    </Text>
                    <Text style={{ color: palette.text, fontSize: 9.5, fontWeight: '700' }}>
                      {compact(agent.tokens)}
                    </Text>
                  </View>
                ))}
              </View>
            </Card>
          ))}
        </View>

        <SectionTitle title="按会话" icon="chatbubble-ellipses-outline" hint="按 Token 排序，最多显示 30 条" />
        <Card style={{ padding: 0 }}>
          {ledger.sessions.slice(0, 30).map((session, index) => (
            <View
              key={`${session.agentId}-${session.sessionId}`}
              style={[
                styles.row,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
              ]}
            >
              <AgentBadge id={session.agentId} name={session.agent} size={26} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: palette.text, fontSize: 12, fontWeight: '600' }} numberOfLines={1}>
                  {prettySessionTitle(session.title) || '（无标题会话）'}
                </Text>
                <Text style={{ color: palette.faint, fontSize: 9.5 }} numberOfLines={1}>
                  {session.agent} · {session.project || '未归属'}
                  {session.model ? ` · ${session.model}` : ''}
                </Text>
                <Text style={{ color: palette.faint, fontSize: 9.5 }}>
                  {session.messageCount} 条消息 · {fmtMinutes(session.minutes)} ·{' '}
                  {session.updatedAt ? timeAgo(session.updatedAt) : '—'}
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 3 }}>
                <Text style={{ color: session.metered ? palette.text : palette.faint, fontSize: 13, fontWeight: '800' }}>
                  {session.metered ? compact(session.tokens) : '未计量'}
                </Text>
                {session.metered ? (
                  <Text
                    style={{
                      fontSize: 8.5,
                      fontWeight: '700',
                      color: sourceColor(session.source, palette),
                    }}
                  >
                    {SOURCE_LABEL[session.source] ?? session.source}
                  </Text>
                ) : (
                  <Chip label="无本地 token" tone="muted" />
                )}
              </View>
            </View>
          ))}
        </Card>

        <SectionTitle title="最近调用" icon="list-outline" hint={`${ledger.recent.length} 条`} />
        <Card style={{ padding: 0 }}>
          {ledger.recent.slice(0, 20).map((call, index) => (
            <View
              key={`${call.timestamp}-${index}`}
              style={[
                styles.row,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
              ]}
            >
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: sourceColor(call.source, palette) }} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ color: palette.text, fontSize: 11.5, fontWeight: '600' }} numberOfLines={1}>
                  {call.agent} · {call.model}
                </Text>
                <Text style={{ color: palette.faint, fontSize: 9.5 }} numberOfLines={1}>
                  {call.project} · {call.timestamp ? timeAgo(call.timestamp) : '—'}
                  {call.durationMs > 0 ? ` · ${(call.durationMs / 1000).toFixed(1)}s` : call.latencyMs > 0 ? ` · ${(call.latencyMs / 1000).toFixed(1)}s` : ''}
                </Text>
              </View>
              <View style={{ alignItems: 'flex-end' }}>
                <Text style={{ color: palette.text, fontSize: 12, fontWeight: '700' }}>
                  {compact(call.tokens)}
                </Text>
                <Text style={{ color: sourceColor(call.source, palette), fontSize: 8.5, fontWeight: '700' }}>
                  {SOURCE_LABEL[call.source] ?? call.source}
                </Text>
              </View>
            </View>
          ))}
        </Card>

        <Text style={{ color: palette.faint, fontSize: 10, lineHeight: 16, paddingHorizontal: 4 }}>
          口径：本地日志实测来自各 CLI 自己写入磁盘的 usage 记录；网关实测来自
          ~/.agent-ledger/llm-calls.jsonl；文本粗估只在没有 usage 记录时按可见正文字数估算（不含上下文重发）；Trae
          IDE / 豆包等云端会话本地拿不到正文与 token，只计入未计量会话。网关与本地日志是两套独立来源，同一请求同时经过两者时可能重复计入。
        </Text>
      </ScrollView>
      <UsageChartModal
        visible={chartOpen}
        models={ledger.models}
        days={daily}
        rangeDays={rangeDays}
        onRange={setRangeDays}
        onClose={() => setChartOpen(false)}
        palette={palette}
      />
    </Screen>
  );
}

function Legend({ color, label, palette }: { color: string; label: string; palette: Palette }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />
      <Text style={{ color: palette.muted, fontSize: 10.5 }}>{label}</Text>
    </View>
  );
}

function MiniStat({
  icon,
  value,
  label,
  palette,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  value: string;
  label: string;
  palette: Palette;
}) {
  return (
    <View
      style={{
        flexBasis: '47%',
        flexGrow: 1,
        borderRadius: radius.md,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: palette.border,
        backgroundColor: palette.surface2,
        padding: 10,
        gap: 2,
      }}
    >
      <Ionicons name={icon} size={13} color={palette.muted} />
      <Text style={{ color: palette.text, fontSize: 14, fontWeight: '700' }}>{value}</Text>
      <Text style={{ color: palette.faint, fontSize: 9.5 }}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  tag: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  agentPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 7,
    paddingHorizontal: 6,
    paddingVertical: 3,
    maxWidth: '100%',
  },
  chartToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  chartHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    marginBottom: 12,
  },
  chartClose: {
    width: 32,
    height: 32,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chartRange: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  chartCard: {
    height: 260,
    marginHorizontal: 16,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 6,
  },
  chartLegendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
});
