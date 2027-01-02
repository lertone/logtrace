import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Text } from '../../components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AgentBadge,
  Card,
  Chip,
  EmptyState,
  Field,
  Loading,
  useDetail,
} from '../../components/ui';
import { fmtTokens, shortPath, timeAgo } from '../../lib/format';
import { ConversationsButton } from '../../components/ConversationsDrawer';
import {
  useActions,
  useAppSelector,
  useChatRecent,
  usePalette,
  useProjects,
} from '../../lib/store';
import type { ProjectView } from '../../lib/types';
import { radius } from '../../lib/theme';

const FILTERS = ['全部', 'Git', '未提交', '有审批'] as const;
type Filter = (typeof FILTERS)[number];

export default function ProjectsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const projects = useProjects();
  const palette = usePalette();
  const chatRecent = useChatRecent();
  const syncing = useAppSelector((state) => state.sync.syncing);
  const hasSnapshot = useAppSelector((state) => state.snapshot !== null);
  const { refresh } = useActions();
  const { open: openDetail } = useDetail();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('全部');

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return projects
      .filter((project) => {
        if (filter === 'Git' && !project.isGit) return false;
        if (filter === '未提交' && !project.dirty) return false;
        if (filter === '有审批' && project.pendingProposals === 0) return false;
        if (!keyword) return true;
        return `${project.name} ${project.alias || ''} ${project.path}`
          .toLowerCase()
          .includes(keyword);
      })
      .sort((a, b) => {
        // 刚聊过 Agent 的项目排到最前，其次才按账本最近活动时间。
        const chatAt = (project: ProjectView) =>
          Math.max(
            chatRecent[project.name] || 0,
            chatRecent[project.id] || 0,
            chatRecent[project.path] || 0,
          );
        const diff = chatAt(b) - chatAt(a);
        if (diff !== 0) return diff;
        return (b.lastActivity || '').localeCompare(a.lastActivity || '');
      });
  }, [projects, query, filter, chatRecent]);

  const openProject = useCallback(
    (project: ProjectView) => {
      router.push({ pathname: '/project/[id]', params: { id: project.id } });
    },
    [router],
  );

  const renderItem = useCallback(
    ({ item }: { item: ProjectView }) => (
      <ProjectRow project={item} onOpen={openProject} onDetail={openDetail} />
    ),
    [openProject, openDetail],
  );

  if (!hasSnapshot) return <Loading label="正在同步项目…" />;

  return (
    <View style={[styles.page, { backgroundColor: palette.bg }]}>
      <View style={[styles.stickyHead, { paddingTop: insets.top + 14 }]}>
        <View style={styles.titleRow}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.eyebrow, { color: palette.muted }]}>PROJECTS</Text>
            <Text style={[styles.title, { color: palette.text }]}>项目</Text>
            <Text style={[styles.subtitle, { color: palette.muted }]}>
              {projects.length} 个已登记项目 · 点开看详情与账本
            </Text>
          </View>
          <ConversationsButton />
        </View>

        <Field
          value={query}
          onChangeText={setQuery}
          placeholder="搜索项目名、别名或路径"
          autoCapitalize="none"
          style={{ marginTop: 14 }}
        />

        <View style={styles.filters}>
          {FILTERS.map((item) => {
            const active = filter === item;
            return (
              <Pressable
                key={item}
                onPress={() => setFilter(item)}
                style={[
                  styles.filter,
                  {
                    backgroundColor: active ? palette.accent : palette.surface,
                    borderColor: active ? palette.accent : palette.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color: active ? palette.accentText : palette.muted,
                    fontSize: 11.5,
                    fontWeight: '600',
                  }}
                >
                  {item}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        windowSize={5}
        refreshControl={
          <RefreshControl
            refreshing={Boolean(syncing)}
            onRefresh={() => refresh()}
            tintColor={palette.muted}
            colors={[palette.accent]}
          />
        }
        ListEmptyComponent={
          <EmptyState
            title="没有匹配的项目"
            hint="换个关键词或筛选条件试试。"
            icon="folder-open-outline"
          />
        }
      />
    </View>
  );
}

const ProjectRow = memo(function ProjectRow({
  project,
  onOpen,
  onDetail,
}: {
  project: ProjectView;
  onOpen: (project: ProjectView) => void;
  onDetail: (item: {
    title: string;
    subtitle: string;
    text: string;
  }) => void;
}) {
  const palette = usePalette();
  return (
    <Card onPress={() => onOpen(project)} style={{ gap: 7 }}>
      <View style={styles.rowTop}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[styles.name, { color: palette.text }]} numberOfLines={1}>
            {project.alias || project.name}
          </Text>
          <Text style={[styles.path, { color: palette.faint }]} numberOfLines={1}>
            {shortPath(project.path)}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={16} color={palette.faint} />
      </View>

      <View style={styles.chips}>
        <Chip
          label={project.isGit ? project.branch || 'git' : '非 Git'}
          icon="git-branch-outline"
        />
        <Chip label={`${fmtTokens(project.tokens)} tok`} tone="violet" />
        {project.dirty ? <Chip label="未提交" tone="warn" /> : null}
        {project.pendingProposals > 0 ? (
          <Chip label={`${project.pendingProposals} 待审批`} tone="danger" />
        ) : null}
      </View>

      <Pressable
        onPress={() =>
          onDetail({
            title: project.alias || project.name,
            subtitle: `${project.lastAgent || '未知 Agent'} · ${timeAgo(project.lastActivity)}`,
            text: project.lastSummary || '还没有账本记录',
          })
        }
      >
        <Text style={[styles.summary, { color: palette.muted }]} numberOfLines={2}>
          {project.lastSummary || '还没有账本记录'}
        </Text>
      </Pressable>
      <View style={styles.foot}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1 }}>
          <AgentBadge id={project.lastAgentId} name={project.lastAgent} size={14} />
          <Text style={[styles.footText, { color: palette.faint }]} numberOfLines={1}>
            {project.lastAgent || '未知 Agent'} · {timeAgo(project.lastActivity)}
          </Text>
        </View>
        <Text style={[styles.footText, { color: palette.faint }]}>
          {project.entryCount} 条记录
        </Text>
      </View>
    </Card>
  );
});

const styles = StyleSheet.create({
  page: { flex: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  stickyHead: { paddingHorizontal: 16, paddingBottom: 8 },
  listContent: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 140, gap: 10 },
  eyebrow: { fontSize: 9.5, letterSpacing: 1.6, fontWeight: '700' },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.8, marginTop: 4 },
  subtitle: { fontSize: 12, marginTop: 5 },
  filters: { flexDirection: 'row', gap: 7, marginTop: 12, marginBottom: 10, flexWrap: 'wrap' },
  filter: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { fontSize: 15, fontWeight: '700' },
  path: { fontSize: 10.5 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
  summary: { fontSize: 11.5, lineHeight: 17, marginTop: 3 },
  foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 3 },
  footText: { fontSize: 10 },
});
