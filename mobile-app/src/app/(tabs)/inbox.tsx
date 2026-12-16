  };

  const confirm = (id: string, action: 'approve' | 'reject') => {
    Alert.alert(
      action === 'approve' ? '批准并提交' : '拒绝提交建议',
      action === 'approve'
        ? '电脑上的 Log Trace 会立即执行 git 提交。确认继续？'
        : '这条建议会标记为已拒绝，不会提交。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: action === 'approve' ? '批准' : '拒绝',
          style: action === 'approve' ? 'default' : 'destructive',
          onPress: () => decide(id, action),
        },
      ],
    );
  };

  return (
    <Screen refreshing={syncing} onRefresh={() => refresh()}>
      <View style={{ paddingTop: insets.top + 14 }}>
        <ConversationsButton style={[styles.headAction, { top: insets.top + 14 }]} />
        <Text style={[styles.eyebrow, { color: palette.muted }]}>NOTIFICATIONS</Text>
        <Text style={[styles.title, { color: palette.text }]}>通知</Text>
        <Text style={[styles.subtitle, { color: palette.muted }]}>
          {pending.length} 条待审批 · 其余为电脑端动态，只读
        </Text>

        {pending.length > 0 && (
          <>
            <SectionTitle title="待审批" icon="shield-checkmark-outline" hint="审批会在电脑上执行" />
            <View style={{ gap: 9 }}>
              {pending.map((item) => (
                <Card key={item.id} style={{ gap: 8 }}>
                  <Pressable
                    onPress={() =>
                      openDetail({
                        title: item.project,
                        subtitle: `${item.sourceAgent || 'Agent'} · ${timeAgo(item.createdAt)}`,
                        text: `${item.message || item.summary || '无提交说明'}\n\n文件：\n${item.fileList.join('\n') || '—'}`,
                      })
                    }
                    style={{ gap: 7 }}
                  >
                    <View style={styles.row}>
                      <AgentBadge id={item.sourceAgent} name={item.sourceAgent} size={20} />
                      <Text style={[styles.project, { color: palette.text }]} numberOfLines={1}>
                        {item.project}
                      </Text>
                      <Chip label="待审批" tone="warn" />
                    </View>
                    <Text style={[styles.message, { color: palette.muted }]} numberOfLines={3}>
                      {item.message || item.summary || '无提交说明'}
                    </Text>
                    <View style={styles.meta}>
                      <Chip label={`${item.files} 文件`} icon="document-text-outline" />
                      <Chip label={`${item.lines} 行`} icon="code-outline" />
                      <Text style={[styles.time, { color: palette.faint }]}>
                        {timeAgo(item.createdAt)}
                      </Text>
                    </View>
                  </Pressable>
                  <View style={styles.actions}>
                    <Btn
                      title="批准"
                      icon="checkmark"
                      small
                      disabled={busyId === item.id}
                      onPress={() => confirm(item.id, 'approve')}
                    />
                    <Btn
                      title="拒绝"
                      icon="close"
                      small
                      variant="danger"
                      disabled={busyId === item.id}
                      onPress={() => confirm(item.id, 'reject')}
                    />
                  </View>
                </Card>
              ))}
            </View>
          </>
        )}

        <SectionTitle title="电脑端动态" icon="desktop-outline" hint="执行完成、提交结果与安全事件" />
        {notices.length === 0 ? (
          <EmptyState title="还没有通知" hint="电脑端执行完待办或提交后，这里会收到消息。" icon="notifications-off-outline" />
        ) : (
          <View style={{ gap: 8 }}>
            {notices.map((item) => {
              const tone =
                item.tone === 'ok'
                  ? palette.ok
                  : item.tone === 'warn'
                    ? palette.warn
                    : item.tone === 'danger'
                      ? palette.danger
                      : palette.muted;
              return (
                <Card
                  key={item.id}
                  style={{ padding: 12, gap: 5 }}
                  onPress={() =>
                    openDetail({
                      title: item.kind,
                      subtitle: `${item.meta || '未归属'} · ${timeAgo(item.time)}`,
                      text: `${item.title}\n\n${item.text}`,
                    })
                  }
                >
                  <View style={styles.row}>
                    <View style={[styles.noticeIcon, { backgroundColor: `${tone}22` }]}>
                      <Ionicons name={item.icon} size={14} color={tone} />
                    </View>
                    {item.agentName || item.agentId ? (
                      <AgentBadge id={item.agentId} name={item.agentName} size={16} />
                    ) : null}
                    <Chip label={item.kind} />
                    <Text style={[styles.time, { color: palette.faint }]}>{timeAgo(item.time)}</Text>
                  </View>
                  <Text style={[styles.entryText, { color: palette.text }]} numberOfLines={2}>
                    {item.title}
                  </Text>
                  <Text style={[styles.entryMeta, { color: palette.faint }]} numberOfLines={1}>
                    {item.text}
                  </Text>
                </Card>
              );
            })}
          </View>
        )}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  headAction: { position: 'absolute', right: 0, top: 0 },
  eyebrow: { fontSize: 9.5, letterSpacing: 1.6, fontWeight: '700' },
  title: { fontSize: 28, fontWeight: '800', letterSpacing: -0.8, marginTop: 4 },
  subtitle: { fontSize: 12, marginTop: 5, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  project: { fontSize: 14.5, fontWeight: '700', flex: 1 },
  message: { fontSize: 12, lineHeight: 18 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  time: { fontSize: 10, marginLeft: 'auto' },
  actions: { flexDirection: 'row', gap: 8, marginTop: 3 },
  entryText: { fontSize: 12.5, lineHeight: 18 },
  entryMeta: { fontSize: 10.5 },
  noticeIcon: {
    width: 24,
    height: 24,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
