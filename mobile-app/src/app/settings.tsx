import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Switch, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../components/Text';
import { Btn, Card, Chip, Divider, Field, Screen, Sheet } from '../components/ui';
import { VersionHistory } from '../components/VersionHistory';
import { timeAgo } from '../lib/format';
import { normalizeBaseUrl } from '../lib/api';
import {
  getTtsRate,
  isTtsEnabled,
  loadTtsSettings,
  setTtsEnabled,
  setTtsRate,
} from '../lib/tts';
import {
  useActions,
  useActiveHostId,
  useApi,
  useAppearance,
  useAppSelector,
  useHosts,
  usePalette,
  useSession,
  useUpdateState,
} from '../lib/store';
import {
  COLOR_FAMILIES,
  FONT_OPTIONS,
  SIZE_OPTIONS,
  fontFamilyFor,
  normalizeHex,
  radius,
  swatchColors,
} from '../lib/theme';

function linkKind(url: string): string {
  if (!url) return '未连接';
  const host = url
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .split(':')[0];
  if (host === '127.0.0.1' || host === 'localhost') return 'USB / 本机回环';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return '局域网直连';
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) {
    return '组网直连（Tailscale/WireGuard）';
  }
  return url.includes('workers.dev') || url.includes('/v1/room/')
    ? '公共中继'
    : '自建中继';
}

/** 卡片标题 + 可选问号：冗长说明收进问号里，点一下展开，默认收起。 */
function CardTitle({ title, help }: { title: string; help?: string }) {
  const palette = usePalette();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>{title}</Text>
        {help ? (
          <Pressable
            onPress={() => setOpen((value) => !value)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={open ? '收起说明' : '展开说明'}
            style={[
              styles.helpDot,
              {
                borderColor: open ? palette.accent : palette.border,
                backgroundColor: open ? palette.accentSoft : palette.surface2,
              },
            ]}
          >
            <Text
              style={{
                color: open ? palette.accent : palette.muted,
                fontSize: 10.5,
                fontWeight: '800',
                lineHeight: 13,
              }}
            >
              ?
            </Text>
          </Pressable>
        ) : null}
      </View>
      {open && help ? (
        <Text style={[styles.hint, { color: palette.muted }]}>{help}</Text>
      ) : null}
    </View>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const palette = usePalette();
  const appearance = useAppearance();
  const session = useSession();
  const api = useApi();
  const hosts = useHosts();
  const activeHostId = useActiveHostId();
  const activeUrl = useAppSelector((state) => state.sync.activeUrl);
  const lastSync = useAppSelector((state) => state.sync.lastSync);
  const update = useUpdateState();
  const updateInfo = update.info;
  const updateChecking = update.checking;
  const updateProgress = update.progress;
  const updateInstalling = update.installing;
  const updateError = update.error;
  const { setAppearance, disconnect, updateHost, checkUpdate, installUpdate } = useActions();
  const [customOpen, setCustomOpen] = useState(false);
  const [customHex, setCustomHex] = useState(appearance.custom);
  const [primaryDraft, setPrimaryDraft] = useState('');
  const [altDraft, setAltDraft] = useState('');
  const [addrBusy, setAddrBusy] = useState(false);
  const [addrNote, setAddrNote] = useState('');
  const [ttsOn, setTtsOn] = useState(isTtsEnabled());
  const [ttsRateValue, setTtsRateValue] = useState(getTtsRate());

  useEffect(() => {
    void loadTtsSettings().then(() => {
      setTtsOn(isTtsEnabled());
      setTtsRateValue(getTtsRate());
    });
  }, []);
  const [probes, setProbes] = useState<
    { url: string; ok: boolean; ms: number; detail: string }[]
  >([]);
  const activeHost = hosts.find((host) => host.id === activeHostId) ?? hosts[0];

  useEffect(() => {
    setPrimaryDraft(session?.baseUrl ?? '');
    setAltDraft((session?.altUrls ?? []).join('\n'));
  }, [session?.baseUrl, session?.altUrls]);

  const saveAddresses = async () => {
    if (!activeHost) return;
    setAddrBusy(true);
    setAddrNote('');
    try {
      await updateHost(activeHost.id, {
        baseUrl: primaryDraft.trim() || activeHost.baseUrl,
        altUrls: altDraft
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean),
      });
      setAddrNote('地址已保存，正在重新连接…');
    } catch (e) {
      setAddrNote(e instanceof Error ? e.message : String(e));
    } finally {
      setAddrBusy(false);
    }
  };

  const testAddresses = async () => {
    if (!api) return;
    setAddrBusy(true);
    setAddrNote('正在测试…');
    try {
      // 测试的是输入框里的地址，不是已保存的旧配置。
      const draft = [primaryDraft, ...altDraft.split('\n')]
        .map((value) => value.trim())
        .filter(Boolean)
        .map((value) => {
          try {
            return normalizeBaseUrl(value);
          } catch {
            return value;
          }
        });
      const result = await api.probe(draft);
      setProbes(result);
      const ok = result.filter((item) => item.ok).length;
      setAddrNote(ok > 0 ? `${ok} 个地址可达` : '所有地址都连不上，检查网络或重新扫码');
    } catch (e) {
      setAddrNote(e instanceof Error ? e.message : String(e));
    } finally {
      setAddrBusy(false);
    }
  };
  const currentUrl = activeUrl || session?.baseUrl || '';
  // 中继地址里带着房间口令，界面上只显示类型，复制走桌面端的按钮。
  const publicRelay = linkKind(currentUrl).includes('中继');

  const confirmDisconnect = () => {
    Alert.alert(
      '退回登录界面',
      '手机将删除本地保存的服务器地址和配对密钥，并返回连接页面。电脑端数据不受影响。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '退回登录',
          style: 'destructive',
          onPress: async () => {
            await disconnect();
            router.replace('/pair');
          },
        },
      ],
    );
  };

  return (
    <Screen>
      <View style={{ paddingTop: 12 }}>
        <Card style={{ gap: 12 }}>
          <CardTitle
            title="连接"
            help="请求会签名并加密，中转服务器只能看到密文；公网中转地址不会显示在界面。主地址优先使用，连不上时会依次尝试备用地址。公共中继地址可在电脑「设置 → 手机配对」里复制，自建中继或组网地址也填在这里。"
          />
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>服务器</Text>
            <Text style={[styles.v, { color: palette.text }]} numberOfLines={1}>
              {publicRelay ? '中继 · 已加密' : currentUrl || '未连接'}
            </Text>
          </View>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>方式</Text>
            <Text style={[styles.v, { color: palette.text }]}>{linkKind(currentUrl)}</Text>
          </View>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>备用地址</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              {session?.altUrls?.length
                ? publicRelay
                  ? '已隐藏'
                  : `${session.altUrls.length} 个`
                : '无'}
            </Text>
          </View>
          {!publicRelay && session?.altUrls?.length ? (
            <View style={{ gap: 3 }}>
              {session.altUrls.map((url) => (
                <Text
                  key={url}
                  style={{ color: palette.faint, fontSize: 10, textAlign: 'right' }}
                  numberOfLines={1}
                >
                  {url}
                </Text>
              ))}
            </View>
          ) : null}
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>上次同步</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              {lastSync ? timeAgo(new Date(lastSync).toISOString()) : '—'}
            </Text>
          </View>
          <Divider />
          <Text style={[styles.subLabel, { color: palette.faint }]}>主地址</Text>
          <Field
            value={primaryDraft}
            onChangeText={setPrimaryDraft}
            placeholder="http://192.168.1.5:8789 或 https://…/v1/room/…"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          {primaryDraft.trim() !== (session?.baseUrl ?? '') ? (
            <Text style={[styles.hint, { color: palette.faint }]}>
              {linkKind(primaryDraft)} · 未保存
            </Text>
          ) : null}

          <Text style={[styles.subLabel, { color: palette.faint }]}>备用地址（每行一个）</Text>
          <Field
            value={altDraft}
            onChangeText={setAltDraft}
            placeholder={'例如：\nhttps://…/v1/room/…'}
            autoCapitalize="none"
            autoCorrect={false}
            multiline
            style={{ minHeight: 76 }}
          />

          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Btn
                title={addrBusy ? '处理中…' : '保存地址'}
                onPress={saveAddresses}
                disabled={addrBusy || !activeHost}
                small
              />
            </View>
            <View style={{ flex: 1 }}>
              <Btn
                title="测试连接"
                onPress={testAddresses}
                disabled={addrBusy || !api}
                variant="ghost"
                small
              />
            </View>
          </View>
          {addrNote ? (
            <Text style={[styles.hint, { color: palette.muted }]}>{addrNote}</Text>
          ) : null}
          {probes.length > 0 ? (
            <View style={{ gap: 6 }}>
              {probes.map((item) => (
                <View key={item.url} style={styles.probeRow}>
                  <Chip
                    label={item.ok ? '可达' : '失败'}
                    tone={item.ok ? 'accent' : 'muted'}
                  />
                  <Text style={[styles.probeText, { color: palette.muted }]} numberOfLines={1}>
                    {linkKind(item.url)} · {item.ms}ms · {item.detail}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          <Btn
            title="重新扫码配对"
            onPress={() => router.push('/pair')}
            variant="ghost"
            icon="qr-code-outline"
            small
          />
        </Card>

        <Card style={{ marginTop: 12, gap: 12 }}>
          <CardTitle
            title="外观"
            help="15 套色系 + 自定义颜色；「跟随主题」会按色系自动配对 Avenir 或 Charter。配色与字体只作用于手机。"
          />

          <View style={styles.modeRow}>
            <Text style={[styles.subLabel, { color: palette.faint }]}>明暗模式</Text>
            <View
              style={[
                styles.modeToggle,
                { borderColor: palette.border, backgroundColor: palette.surface2 },
              ]}
            >
              {(['dark', 'light'] as const).map((item) => {
                const active = appearance.mode === item;
                return (
                  <Pressable
                    key={item}
                    onPress={() => setAppearance({ mode: item })}
                    style={[styles.modeBtn, active && { backgroundColor: palette.surface }]}
                  >
                    <Ionicons
                      name={item === 'dark' ? 'moon-outline' : 'sunny-outline'}
                      size={12}
                      color={active ? palette.text : palette.faint}
                    />
                    <Text
                      style={[
                        styles.modeLabel,
                        { color: active ? palette.text : palette.faint },
                      ]}
                    >
                      {item === 'dark' ? '深色' : '浅色'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <Text style={[styles.subLabel, { color: palette.faint }]}>配色</Text>
          <View style={styles.swatchRow}>
            {COLOR_FAMILIES.map((family) => {
              const { dark, light } = swatchColors(family);
              const active = appearance.color === family.id;
              return (
                <Pressable
                  key={family.id}
                  onPress={() => setAppearance({ color: family.id })}
                  accessibilityRole="button"
                  accessibilityLabel={family.name}
                  accessibilityState={{ selected: active }}
                  style={[
                    styles.swatchRing,
                    { borderColor: active ? palette.accent : 'transparent' },
                  ]}
                >
                  <LinearGradient
                    colors={[dark, dark, light, light] as const}
                    locations={[0, 0.5, 0.5, 1]}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.swatchCircle}
                  />
                </Pressable>
              );
            })}
            <Pressable
              onPress={() => {
                setCustomHex(appearance.custom);
                setCustomOpen(true);
              }}
              accessibilityRole="button"
              accessibilityLabel="自定义颜色"
              style={[
                styles.swatchRing,
                { borderColor: appearance.color === 'custom' ? palette.accent : 'transparent' },
              ]}
            >
              <View
                style={[
                  styles.swatchCircle,
                  styles.swatchCustom,
                  {
                    backgroundColor:
                      appearance.color === 'custom' ? appearance.custom : palette.surface3,
                  },
                ]}
              >
                <Ionicons
                  name="eyedrop-outline"
                  size={15}
                  color={appearance.color === 'custom' ? '#ffffff' : palette.muted}
                />
              </View>
            </Pressable>
          </View>

          <Text style={[styles.subLabel, { color: palette.faint }]}>字体</Text>
          <View style={styles.choiceRow}>
            {FONT_OPTIONS.map((option) => {
              const active = appearance.font === option.id;
              return (
                <Pressable
                  key={option.id}
                  onPress={() => setAppearance({ font: option.id })}
                  style={[
                    styles.choiceChip,
                    {
                      borderColor: active ? palette.accent : palette.border,
                      backgroundColor: active ? palette.accentSoft : palette.surface2,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.choiceLabel,
                      {
                        color: active ? palette.text : palette.muted,
                        fontFamily: fontFamilyFor({ ...appearance, font: option.id }, 400),
                      },
                    ]}
                  >
                    {option.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.subLabel, { color: palette.faint }]}>字号</Text>
          <View style={styles.choiceRow}>
            {SIZE_OPTIONS.map((option) => {
              const active = appearance.size === option.id;
              return (
                <Pressable
                  key={option.id}
                  onPress={() => setAppearance({ size: option.id })}
                  style={[
                    styles.choiceChip,
                    {
                      borderColor: active ? palette.accent : palette.border,
                      backgroundColor: active ? palette.accentSoft : palette.surface2,
                    },
                  ]}
                >
                  <Text style={[styles.choiceLabel, { color: active ? palette.text : palette.muted }]}>
                    {option.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Card>

        <Sheet
          visible={customOpen}
          onClose={() => setCustomOpen(false)}
          title="自定义颜色"
        >
          <View style={{ gap: 10, paddingBottom: 8 }}>
            <Field
              label="颜色值"
              value={customHex}
              onChangeText={setCustomHex}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="#3b82f6"
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 16,
                  backgroundColor: normalizeHex(customHex) ?? palette.surface3,
                  borderWidth: 1,
                  borderColor: palette.border,
                }}
              />
              <Text style={{ color: palette.muted, fontSize: 11 }}>
                {normalizeHex(customHex) ? '有效颜色' : '格式不正确'}
              </Text>
            </View>
            <Btn
              title="应用颜色"
              onPress={() => {
                const hex = normalizeHex(customHex);
                if (!hex) return;
                setAppearance({ color: 'custom', custom: hex });
                setCustomOpen(false);
              }}
            />
          </View>
        </Sheet>

        <Card style={{ marginTop: 12, gap: 10 }}>
          <CardTitle
            title="语音朗读"
            help="AI 助手与 Agent 对话的回复用系统语音合成朗读出来。开关只作用于手机；电脑端在「设置 → 通用 → 语音朗读」里单独开关。"
          />
          <View style={styles.kv}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: palette.text, fontSize: 12.5, fontWeight: '600' }}>
                回复语音朗读（TTS）
              </Text>
              <Text style={[styles.hint, { color: palette.muted, marginTop: 2 }]}>
                默认关闭，开启后每次 Agent 回复结束都会读出来
              </Text>
            </View>
            <Switch
              value={ttsOn}
              onValueChange={(value) => {
                setTtsOn(value);
                void setTtsEnabled(value);
              }}
              trackColor={{ false: palette.border, true: palette.accent }}
              thumbColor={palette.surface}
            />
          </View>
          {ttsOn ? (
            <View style={styles.kv}>
              <Text style={[styles.k, { color: palette.muted }]}>语速</Text>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                {[0.8, 1, 1.2, 1.5].map((value) => (
                  <Pressable
                    key={value}
                    onPress={() => {
                      setTtsRateValue(value);
                      void setTtsRate(value);
                    }}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: ttsRateValue === value ? palette.accent : palette.border,
                      backgroundColor:
                        ttsRateValue === value ? palette.accentSoft : palette.surface2,
                    }}
                  >
                    <Text
                      style={{
                        color: ttsRateValue === value ? palette.accent : palette.muted,
                        fontSize: 11.5,
                        fontWeight: '600',
                      }}
                    >
                      {value.toFixed(1)}×
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
        </Card>

        <Card style={{ marginTop: 12, gap: 10 }}>
          <View style={styles.kv}>
            <View style={{ flex: 1 }}>
              <CardTitle
                title="应用更新"
                help="启动 App 或回到前台时会自动检查新版本；发现后一键下载并拉起系统安装。"
              />
            </View>
            <Chip
              label={updateInfo ? `发现 v${updateInfo.version}` : updateChecking ? '检查中…' : '自动检测'}
              tone={updateInfo ? 'accent' : 'muted'}
              icon={updateInfo ? 'arrow-up-circle-outline' : 'cloud-download-outline'}
            />
          </View>
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>当前版本</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              v{Constants.expoConfig?.version ?? '—'}
              {Constants.nativeBuildVersion ? ` (${Constants.nativeBuildVersion})` : ''}
            </Text>
          </View>
          {updateInfo ? (
            <>
              <Text style={[styles.hint, { color: palette.muted }]}>
                新版本 v{updateInfo.version}
                {updateInfo.size ? ` · ${(updateInfo.size / 1048576).toFixed(1)} MB` : ''}
                {updateInfo.publishedAt ? ` · ${timeAgo(updateInfo.publishedAt)}` : ''}
              </Text>
              {updateInfo.notes.length > 0 ? (
                <View style={{ gap: 3 }}>
                  {updateInfo.notes.slice(0, 4).map((line) => (
                    <Text key={line} style={[styles.hint, { color: palette.faint }]}>
                      · {line}
                    </Text>
                  ))}
                </View>
              ) : null}
              <Btn
                title={
                  updateInstalling
                    ? updateProgress != null
                      ? `下载中 ${Math.round(updateProgress * 100)}%`
                      : '正在下载安装包…'
                    : '下载并安装新版本'
                }
                onPress={() => void installUpdate()}
                disabled={updateInstalling}
                icon="download-outline"
              />
              {updateInstalling && updateProgress != null ? (
                <View
                  style={{
                    height: 4,
                    borderRadius: 2,
                    backgroundColor: palette.surface3,
                    overflow: 'hidden',
                  }}
                >
                  <View
                    style={{
                      width: `${Math.round(updateProgress * 100)}%`,
                      height: 4,
                      backgroundColor: palette.accent,
                    }}
                  />
                </View>
              ) : null}
            </>
          ) : (
            <Text style={[styles.hint, { color: palette.faint }]}>已是最新版本</Text>
          )}
          {updateError ? (
            <Text style={[styles.hint, { color: palette.muted }]}>{updateError}</Text>
          ) : null}
          <Btn
            title={updateChecking ? '检查中…' : '检查新版本'}
            onPress={() => void checkUpdate(true)}
            disabled={updateChecking}
            variant="ghost"
            icon="refresh-outline"
            small
          />
        </Card>

        <Card style={{ marginTop: 12, gap: 10 }}>
          <CardTitle
            title="关于"
            help="账本、密钥和人设都留在电脑；手机只读取同步快照。"
          />
          <View style={styles.kv}>
            <Text style={[styles.k, { color: palette.muted }]}>版本</Text>
            <Text style={[styles.v, { color: palette.text }]}>
              Mobile {Constants.expoConfig?.version ?? '—'}
              {Constants.nativeBuildVersion ? ` (${Constants.nativeBuildVersion})` : ''}
            </Text>
          </View>
          <VersionHistory />
        </Card>

        <Btn
          title="退回登录界面"
          variant="danger"
          icon="log-out-outline"
          onPress={confirmDisconnect}
          style={{ marginTop: 22 }}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  cardTitle: { fontSize: 14.5, fontWeight: '700' },
  helpDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kv: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  k: { fontSize: 11.5 },
  v: { fontSize: 12, fontWeight: '500', flexShrink: 1, textAlign: 'right', maxWidth: '72%' },
  hint: { fontSize: 10.5, lineHeight: 16 },
  subLabel: { fontSize: 10, lineHeight: 14, fontWeight: '600', letterSpacing: 0.06 },
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  modeToggle: {
    flexDirection: 'row',
    gap: 3,
    padding: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  modeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 26,
    paddingHorizontal: 9,
    borderRadius: radius.pill,
  },
  modeLabel: { fontSize: 10.5, fontWeight: '600' },
  swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  swatchRing: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 2,
    padding: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swatchCircle: { width: 32, height: 32, borderRadius: 16 },
  swatchCustom: { alignItems: 'center', justifyContent: 'center' },
  choiceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choiceChip: {
    height: 30,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  choiceLabel: { fontSize: 11, fontWeight: '600' },
  probeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  probeText: { fontSize: 10.5, flex: 1 },
});
