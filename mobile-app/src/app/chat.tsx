                              color: palette.muted,
                              fontSize: 10.5,
                              lineHeight: 15,
                              marginTop: 2,
                            }}
                          >
                            {option.description}
                          </Text>
                        ) : null}
                        {showModelValue(option) ? (
                          <Text
                            numberOfLines={1}
                            style={{
                              color: palette.faint,
                              fontSize: 9.5,
                              marginTop: 2,
                            }}
                          >
                            {option.value}
                          </Text>
                        ) : null}
                      </View>
                      {applying ? (
                        <ActivityIndicator size="small" color={palette.accent} />
                      ) : activeOption ? (
                        <Ionicons name="checkmark-circle" size={18} color={palette.accent} />
                      ) : null}
                    </Pressable>
                  );
                })}
                {filteredModels.length === 0 ? (
                  <Text style={{ color: palette.faint, fontSize: 11.5 }}>没有匹配的模型</Text>
                ) : null}
              </View>
            </ScrollView>
          ) : !modelLoading && !modelError && modelInfo ? (
            <Text style={{ color: palette.faint, fontSize: 11.5 }}>
              这个 Agent 没有提供可切换的模型。
            </Text>
          ) : null}
          <Text style={{ color: palette.faint, fontSize: 10, lineHeight: 15 }}>
            切换只影响当前会话；回复进行中需等本轮结束后再切换。
          </Text>
        </View>
      </Sheet>

      {filesOpen ? (
        <View style={styles.filesWrap}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setFilesOpen(false)} />
          <View
            style={[
              styles.filesPanel,
              {
                backgroundColor: palette.bgElev,
                borderColor: palette.border,
                paddingBottom: insets.bottom + 14,
              },
            ]}
          >
            <View style={styles.filesHead}>
              <Text style={[styles.rowTitle, { color: palette.text }]}>文件附件</Text>
              <Pressable onPress={() => setFilesOpen(false)} hitSlop={8}>
                <Ionicons name="close" size={16} color={palette.faint} />
              </Pressable>
            </View>
            <Text style={{ color: palette.faint, fontSize: 10.5, lineHeight: 16, marginBottom: 10 }}>
              这段会话里 Agent 产出的文件。右滑可再次打开；下载会交给系统分享，保存到手机。
            </Text>
            {artifacts.length === 0 ? (
              <Text style={{ color: palette.faint, fontSize: 11.5, lineHeight: 19 }}>
                还没有产物文件。可以让 Agent 生成文件后再来看，或在对话输入框里附上本机文件。
              </Text>
            ) : (
              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 8 }}>
                {artifacts.map((item) => (
                  <View
                    key={item.path}
                    style={[styles.fileRow, { borderColor: palette.border }]}
                  >
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text
                        numberOfLines={1}
                        style={{ color: palette.text, fontSize: 12, fontWeight: '600' }}
                      >
                        {item.name}
                      </Text>
                      <Text numberOfLines={1} style={{ color: palette.faint, fontSize: 9.5 }}>
                        {item.path}
                      </Text>
                    </View>
                    <Pressable
                      onPress={async () => {
                        if (!api) return;
                        try {
                          await api.fileOpen(item.path);
                          show('已在电脑打开', 'ok');
                        } catch (e) {
                          show(e instanceof Error ? e.message : String(e), 'error');
                        }
                      }}
                      style={[styles.fileBtn, { borderColor: palette.border }]}
                    >
                      <Ionicons name="desktop-outline" size={12} color={palette.muted} />
                      <Text style={{ color: palette.muted, fontSize: 10 }}>电脑</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void downloadFile(item)}
                      disabled={downloading === item.path}
                      style={[styles.fileBtn, { borderColor: palette.accent }]}
                    >
                      {downloading === item.path ? (
                        <ActivityIndicator size="small" color={palette.accent} />
                      ) : (
                        <Ionicons name="download-outline" size={12} color={palette.accent} />
                      )}
                      <Text style={{ color: palette.accent, fontSize: 10 }}>
                        {downloading === item.path ? '下载中…' : '下载'}
                      </Text>
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      ) : null}

      <Sheet visible={!!artifact} onClose={() => setArtifact(null)} title={artifact?.name ?? '产物'}>
        <Text style={{ color: palette.faint, fontSize: 10.5, marginBottom: 10 }} numberOfLines={2}>
          {artifact?.path}
        </Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Btn
            title="在电脑打开"
            small
            onPress={async () => {
              if (!api || !artifact) return;
              try {
                await api.fileOpen(artifact.path);
                show('已在电脑打开', 'ok');
              } catch (e) {
                show(e instanceof Error ? e.message : String(e), 'error');
              }
            }}
          />
          <Btn
            title={artifactBusy ? '下载中…' : '下载到手机'}
            small
            disabled={artifactBusy}
            onPress={() => artifact && void downloadFile(artifact)}
          />
        </View>
        <Text style={{ color: palette.faint, fontSize: 10.5, marginTop: 10, lineHeight: 16 }}>
          下载后会打开系统分享，可保存到文件或相册；超过 15MB 的文件请在电脑端打开。
        </Text>
      </Sheet>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  hint: { fontSize: 11, paddingHorizontal: space.lg, paddingTop: 8, lineHeight: 17 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  rowMain: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 13, fontWeight: '600' },
  rowSub: { fontSize: 10.5, marginTop: 2 },
  listBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: space.lg,
    paddingTop: 10,
    paddingBottom: 4,
  },
  pickLabel: { fontSize: 11.5, fontWeight: '700', marginBottom: 8 },
  pickWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  pickRow: { flexDirection: 'row', gap: 7 },
  pickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  detailHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  msgRow: { width: '100%', alignItems: 'flex-start' },
  msgRowUser: { alignItems: 'flex-end' },
  msgRowAgent: { alignItems: 'flex-start' },
  bubble: {
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 9,
    maxWidth: '90%',
  },
  tools: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  codeBlock: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 11.5,
    lineHeight: 17,
    color: '#d7dad9',
    backgroundColor: '#0b0c0d',
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  composer: {
    paddingHorizontal: 12,
    paddingTop: 8,
    borderTopWidth: 1,
    gap: 6,
  },
  modelBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    maxWidth: '100%',
    height: 26,
    paddingHorizontal: 9,
    borderWidth: 1,
    borderRadius: 13,
  },
  modelSearch: {
    height: 36,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    fontSize: 12,
  },
  modelState: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 4,
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  jumpBtn: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: 96,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 14,
    borderWidth: 1,
    zIndex: 20,
  },
  composerRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  attachBtn: {
    width: 36,
    height: 42,
    borderWidth: 1,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachmentsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  attachmentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 24,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 6,
  },
  bubbleMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  artifacts: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  artifact: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 26,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 6,
    maxWidth: '100%',
  },
  filesWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    zIndex: 30,
  },
  filesPanel: {
    width: '86%',
    maxWidth: 380,
    height: '100%',
    borderLeftWidth: 1,
    paddingHorizontal: 14,
    paddingTop: 16,
  },
  filesHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 8,
  },
  fileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 28,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 7,
  },
  manageInput: {
    height: 42,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 11,
    fontSize: 13,
  },
  input: {
    flex: 1,
    minHeight: 42,
    maxHeight: 120,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 11,
    paddingVertical: 9,
    fontSize: 13,
  },});
