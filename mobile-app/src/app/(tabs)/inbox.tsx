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
