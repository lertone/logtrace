import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from './Text';
import { VERSION_HISTORY } from '../lib/changelog';
import { usePalette } from '../lib/store';
import type { Palette } from '../lib/theme';

/** 设置页的版本列表：每个版本写明新增 / 变更 / 修复，没有新增功能也直接写出来。 */
export function VersionHistory() {
  const palette = usePalette();
  const current = Constants.expoConfig?.version ?? '';
  const [openVersion, setOpenVersion] = useState<string | null>(
    VERSION_HISTORY[0]?.version ?? null,
  );

  return (
    <View style={{ gap: 6 }}>
      <Text style={[styles.label, { color: palette.faint }]}>版本历史</Text>
      {VERSION_HISTORY.map((note) => {
        const open = openVersion === note.version;
        const isCurrent = note.version === current;
        return (
          <View
            key={note.version}
            style={[
              styles.item,
              { borderColor: open ? palette.accentLine : palette.border, backgroundColor: palette.surface2 },
            ]}
          >
            <Pressable
              onPress={() => setOpenVersion(open ? null : note.version)}
              style={styles.head}
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
            >
              <Text style={[styles.version, { color: palette.text }]}>v{note.version}</Text>
              {isCurrent ? (
                <View style={[styles.badge, { backgroundColor: palette.accentSoft }]}>
                  <Text style={{ color: palette.accent, fontSize: 9.5, fontWeight: '700' }}>
                    当前
                  </Text>
                </View>
              ) : null}
              <Text style={[styles.date, { color: palette.faint }]}>{note.date}</Text>
              <Ionicons
                name={open ? 'chevron-up' : 'chevron-down'}
                size={13}
                color={palette.faint}
              />
            </Pressable>
            {open ? (
              <View style={styles.body}>
                <Section title="新增" items={note.added} empty="无新增功能" palette={palette} />
                {note.changed.length > 0 ? (
                  <Section title="变更" items={note.changed} palette={palette} />
                ) : null}
                {note.fixed.length > 0 ? (
                  <Section title="修复" items={note.fixed} palette={palette} />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function Section({
  title,
  items,
  empty,
  palette,
}: {
  title: string;
  items: string[];
  empty?: string;
  palette: Palette;
}) {
  return (
    <View style={{ gap: 3 }}>
      <Text style={[styles.sectionTitle, { color: palette.muted }]}>{title}</Text>
      {items.length === 0 ? (
        <Text style={[styles.bullet, { color: palette.faint }]}>{empty ?? '无'}</Text>
      ) : (
        items.map((item) => (
          <Text key={item} style={[styles.bullet, { color: palette.text }]}>
            · {item}
          </Text>
        ))
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 10, lineHeight: 14, fontWeight: '600', letterSpacing: 0.06 },
  item: { borderRadius: 11, borderWidth: 1, overflow: 'hidden' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 9 },
  version: { fontSize: 12.5, fontWeight: '700' },
  badge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 999 },
  date: { fontSize: 10, marginLeft: 'auto' },
  body: { paddingHorizontal: 10, paddingBottom: 10, gap: 8 },
  sectionTitle: { fontSize: 10.5, fontWeight: '700' },
  bullet: { fontSize: 11, lineHeight: 16.5 },
});
