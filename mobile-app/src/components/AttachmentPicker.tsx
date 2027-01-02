import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { Text } from './Text';
import { useApi, useAppSelector, usePalette } from '../lib/store';
import { uploadFileFromUri } from '../lib/file-transfer';

export type PickedAttachment = { name: string; path: string };

/**
 * 手机端给待办/速记添加附件：先选文件，上传到电脑的 inbox，
 * 再把桌面端返回的路径随 capture 一起提交。
 */
export function AttachmentPicker({
  value,
  onChange,
  max = 5,
  label = '添加附件',
}: {
  value: PickedAttachment[];
  onChange: (next: PickedAttachment[]) => void;
  max?: number;
  label?: string;
}) {
  const api = useApi();
  const palette = usePalette();
  const online = useAppSelector((state) => state.sync.online);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const pick = async () => {
    if (!api || busy) return;
    if (!online) {
      setError('离线时不能上传附件，联网后再添加');
      return;
    }
    try {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
        type: '*/*',
      });
      if (result.canceled || !result.assets.length) return;
      setBusy(true);
      setError('');
      const uploaded: PickedAttachment[] = [];
      for (const asset of result.assets) {
        try {
          const info = await uploadFileFromUri(api, {
            name: asset.name || 'file',
            uri: asset.uri,
            size: asset.size,
          });
          uploaded.push({ name: info.name || asset.name || 'file', path: info.path });
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      }
      if (uploaded.length) {
        const merged = [...value];
        for (const file of uploaded) {
          if (!merged.some((item) => item.path === file.path)) merged.push(file);
        }
        onChange(merged.slice(0, max));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 6 }}>
      <View style={styles.head}>
        <Pressable
          onPress={() => void pick()}
          disabled={busy}
          style={[styles.add, { borderColor: palette.border, backgroundColor: palette.surface2 }]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={palette.muted} />
          ) : (
            <Ionicons name="attach" size={15} color={palette.muted} />
          )}
          <Text style={{ color: palette.muted, fontSize: 11, fontWeight: '600' }}>
            {busy ? '上传中…' : label}
          </Text>
        </Pressable>
        {value.length > 0 ? (
          <Text style={{ color: palette.faint, fontSize: 10 }}>
            {value.length}/{max}
          </Text>
        ) : null}
      </View>
      {value.length > 0 ? (
        <View style={styles.chips}>
          {value.map((item) => (
            <View
              key={item.path}
              style={[styles.chip, { borderColor: palette.border, backgroundColor: palette.surface2 }]}
            >
              <Ionicons name="document-outline" size={11} color={palette.muted} />
              <Text numberOfLines={1} style={{ color: palette.text, fontSize: 10.5, maxWidth: 150 }}>
                {item.name}
              </Text>
              <Pressable
                hitSlop={6}
                onPress={() => onChange(value.filter((entry) => entry.path !== item.path))}
              >
                <Ionicons name="close" size={11} color={palette.faint} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {error ? (
        <Text style={{ color: palette.danger, fontSize: 10.5, lineHeight: 15 }}>{error}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  add: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 32,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderRadius: 8,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 26,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderRadius: 6,
  },
});
