import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import {
  ActivityIndicator,
  Dimensions,
  Image,
  Keyboard,
  Modal,
  PanResponder,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { Text } from './Text';
import { findAgentLogo, isLightAgentColor } from './agentLogos';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  useApi,
  useAppearance,
  useAppSelector,
  useMode,
  usePalette,
} from '../lib/store';
import { AttachmentPicker, type PickedAttachment } from './AttachmentPicker';
import { radius, space, fontScaleFor } from '../lib/theme';
import type { Attachment } from '../lib/types';

type IconName = ComponentProps<typeof Ionicons>['name'];

export function Screen({
  children,
  scroll = true,
  refreshing,
  onRefresh,
  padded = true,
  stickyHeaderIndices,
}: {
  children: ReactNode;
  scroll?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
  padded?: boolean;
  stickyHeaderIndices?: number[];
}) {
  const palette = usePalette();
  const syncing = useAppSelector((state) => state.sync.syncing);
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  const isRefreshing = refreshing ?? syncing;
  const style = useMemo(
    () => ({ backgroundColor: palette.bg, paddingBottom: insets.bottom }),
    [palette.bg, insets.bottom],
  );
  if (!scroll) {
    return (
      <View
        style={[
          styles.flex,
          style,
          padded && { paddingHorizontal: space.lg },
        ]}
      >
        {children}
      </View>
    );
  }
  return (
    <ScrollView
      style={[styles.flex, { backgroundColor: palette.bg }]}
      contentContainerStyle={[
        { paddingBottom: 120 + insets.bottom + keyboard },
        padded && { paddingHorizontal: space.lg },
      ]}
      keyboardShouldPersistTaps="handled"
      stickyHeaderIndices={stickyHeaderIndices}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={Boolean(isRefreshing)}
            onRefresh={onRefresh}
            tintColor={palette.muted}
            colors={[palette.accent]}
          />
        ) : undefined
      }
    >
      {children}
    </ScrollView>
  );
}

export function Card({
  children,
  style,
  onPress,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  onPress?: () => void;
}) {
  const palette = usePalette();
  const body = (
    <View
      style={[
        styles.card,
        {
          backgroundColor: palette.surface,
          borderColor: palette.border,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) =>
        pressed && { opacity: 0.9, transform: [{ scale: 0.985 }] }
      }
    >
      {body}
    </Pressable>
  );
}

export function Chip({
  label,
  tone = 'muted',
  icon,
}: {
  label: string;
  tone?: 'muted' | 'ok' | 'warn' | 'danger' | 'accent' | 'violet';
  icon?: IconName;
}) {
  const palette = usePalette();
  const colors = {
    muted: { bg: palette.surface2, fg: palette.muted },
    ok: { bg: palette.okSoft, fg: palette.ok },
    warn: { bg: palette.warnSoft, fg: palette.warn },
    danger: { bg: palette.dangerSoft, fg: palette.danger },
    accent: { bg: palette.accentSoft, fg: palette.text },
    violet: { bg: palette.violetSoft, fg: palette.violet },
  }[tone];
  return (
    <View style={[styles.chip, { backgroundColor: colors.bg }]}>
      {icon && <Ionicons name={icon} size={11} color={colors.fg} />}
      <Text style={[styles.chipText, { color: colors.fg }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function Btn({
  title,
  onPress,
  icon,
  variant = 'primary',
  disabled,
  small,
  style,
}: {
  title: string;
  onPress: () => void;
  icon?: IconName;
  variant?: 'primary' | 'ghost' | 'danger' | 'soft';
  disabled?: boolean;
  small?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const palette = usePalette();
  const bg =
    variant === 'primary'
      ? palette.accent
      : variant === 'danger'
        ? palette.dangerSoft
        : variant === 'soft'
          ? palette.accentSoft
          : 'transparent';
  const fg =
    variant === 'primary' ? palette.accentText : variant === 'danger' ? palette.danger : palette.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.btn,
        small && styles.btnSmall,
        {
          backgroundColor: bg,
          borderColor: variant === 'ghost' ? palette.border : 'transparent',
          borderWidth: variant === 'ghost' ? 1 : 0,
          opacity: disabled ? 0.45 : pressed ? 0.82 : 1,
        },
        style,
      ]}
    >
      {icon && <Ionicons name={icon} size={small ? 13 : 15} color={fg} />}
      <Text style={[styles.btnText, small && { fontSize: 12 }, { color: fg }]}>{title}</Text>
    </Pressable>
  );
}

export function SectionTitle({
  title,
  hint,
  action,
  icon,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
  icon?: IconName;
}) {
  const palette = usePalette();
  return (
    <View style={styles.sectionHead}>
      <View style={{ flex: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {icon ? <Ionicons name={icon} size={15} color={palette.muted} /> : null}
          <Text style={[styles.sectionTitle, { color: palette.text }]}>{title}</Text>
        </View>
        {hint ? (
          <Text style={[styles.sectionHint, { color: palette.muted }]} numberOfLines={2}>
            {hint}
          </Text>
        ) : null}
      </View>
      {action}
    </View>
  );
}

export function Stat({
  label,
  value,
  foot,
  icon,
  compact,
}: {
  label: string;
  value: string;
  foot?: string;
  icon?: IconName;
  compact?: boolean;
}) {
  const palette = usePalette();
  return (
    <View
      style={[
        styles.stat,
        compact && styles.statCompact,
        { backgroundColor: palette.surface, borderColor: palette.border },
      ]}
    >
      <View style={styles.statTop}>
        <Text style={[styles.statLabel, { color: palette.muted }]} numberOfLines={1}>
          {label}
        </Text>
        {icon && <Ionicons name={icon} size={compact ? 11 : 13} color={palette.faint} />}
      </View>
      <Text
        style={[
          styles.statValue,
          compact && { fontSize: 18, letterSpacing: -0.2 },
          { color: palette.text },
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {value}
      </Text>
      {foot ? (
        <Text style={[styles.statFoot, { color: palette.faint }]} numberOfLines={compact ? 1 : 2}>
          {foot}
        </Text>
      ) : null}
    </View>
  );
}

export function Field({
  label,
  style,
  ...props
}: TextInputProps & { label?: string; style?: StyleProp<ViewStyle> }) {
  const palette = usePalette();
  const appearance = useAppearance();
  return (
    <View style={[{ gap: 6 }, style]}>
      {label ? <Text style={[styles.fieldLabel, { color: palette.muted }]}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={palette.faint}
        style={[
          styles.input,
          {
            backgroundColor: palette.surface2,
            borderColor: palette.border,
            color: palette.text,
            fontSize: 14 * fontScaleFor(appearance.size),
          },
        ]}
        {...props}
      />
    </View>
  );
}

export function EmptyState({
  title,
  hint,
  icon = 'file-tray-outline',
}: {
  title: string;
  hint?: string;
  icon?: IconName;
}) {
  const palette = usePalette();
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={30} color={palette.faint} />
      <Text style={[styles.emptyTitle, { color: palette.text }]}>{title}</Text>
      {hint ? <Text style={[styles.emptyHint, { color: palette.muted }]}>{hint}</Text> : null}
    </View>
  );
}

/// Android edge-to-edge 下窗口不会随输入法缩放，统一用键盘高度做底部避让。
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (event) =>
      setHeight(event.endCoordinates.height),
    );
    const hide = Keyboard.addListener('keyboardDidHide', () => setHeight(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return height;
}

export function Sheet({
  visible,
  onClose,
  title,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  // 底部横杠支持上下拖动改高度：默认自适应内容，拖动后在 180 ~ 88% 屏高之间。
  const maxHeight = Math.round(Dimensions.get('window').height * 0.88);
  const [height, setHeight] = useState<number | null>(null);
  const drag = useRef({ startY: 0, startHeight: 0 }).current;
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (_, gesture) => {
          drag.startY = gesture.y0;
          drag.startHeight = height ?? maxHeight;
        },
        onPanResponderMove: (_, gesture) => {
          const next = Math.min(
            maxHeight,
            Math.max(180, drag.startHeight + (drag.startY - gesture.moveY)),
          );
          setHeight(next);
        },
      }),
    [drag, height, maxHeight],
  );
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={[styles.backdrop, { backgroundColor: palette.overlay }]} onPress={onClose} />
      <View style={styles.sheetAvoider} pointerEvents="box-none">
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.bgElev,
              borderColor: palette.border,
              // 输入法弹出时把整张面板抬到键盘上方，写入按钮始终可见。
              bottom: keyboard,
              maxHeight: Math.max(200, maxHeight - keyboard),
              paddingBottom: Math.max(insets.bottom, 14),
              height:
                height !== null ? Math.min(height, Math.max(200, maxHeight - keyboard)) : undefined,
            },
          ]}
        >
          <View style={styles.sheetHandle} {...responder.panHandlers}>
            <View style={[styles.sheetBar, { backgroundColor: palette.borderStrong }]} />
          </View>
          <View style={styles.sheetHead}>
            <Text style={[styles.sheetTitle, { color: palette.text }]}>{title}</Text>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={20} color={palette.muted} />
            </Pressable>
          </View>
          <View style={height !== null ? { flex: 1, minHeight: 0 } : undefined}>{children}</View>
        </View>
      </View>
    </Modal>
  );
}

export function Loading({ label = '正在连接桌面端…' }: { label?: string }) {
  const palette = usePalette();
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={palette.accent} />
      <Text style={[styles.loadingText, { color: palette.muted }]}>{label}</Text>
    </View>
  );
}

export function Divider() {
  const palette = usePalette();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: palette.border }} />;
}

type ToastTone = 'ok' | 'error' | 'info';
interface ToastValue {
  show: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const palette = usePalette();
  const [toast, setToast] = useState<{ message: string; tone: ToastTone } | null>(null);
  const insets = useSafeAreaInsets();

  const show = useCallback((message: string, tone: ToastTone = 'info') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  const value = useMemo(() => ({ show }), [show]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      {toast ? (
        <View
          pointerEvents="none"
          style={[
            styles.toast,
            {
              bottom: insets.bottom + 92,
              backgroundColor: palette.bgElev,
              borderColor:
                toast.tone === 'ok'
                  ? palette.ok
                  : toast.tone === 'error'
                    ? palette.danger
                    : palette.borderStrong,
            },
          ]}
        >
          <Ionicons
            name={
              toast.tone === 'ok'
                ? 'checkmark-circle'
                : toast.tone === 'error'
                  ? 'alert-circle'
                  : 'information-circle'
            }
            size={16}
            color={
              toast.tone === 'ok'
                ? palette.ok
                : toast.tone === 'error'
                  ? palette.danger
                  : palette.info
            }
          />
          <Text style={[styles.toastText, { color: palette.text }]} numberOfLines={3}>
            {toast.message}
          </Text>
        </View>
      ) : null}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside ToastProvider');
  return context;
}

/// 没有品牌 Logo 的 Agent（如 Log Trace 自身或临时来源）才退回首字母色块。
const FALLBACK_BRANDS: Record<string, { label: string; color: string }> = {
  'log trace': { label: 'L', color: '#3f3f46' },
  logtrace: { label: 'L', color: '#3f3f46' },
  cine: { label: 'C', color: '#0ea5e9' },
  cindy: { label: 'C', color: '#0ea5e9' },
};

/**
 * 小尺寸 Agent 品牌 Logo 方块。
 * 优先使用桌面端同一套真实 Logo（react-native-svg 绘制）；近白色 Logo（OpenCode、
 * Codex、Copilot 等）在浅色主题下自动换成深色，避免白底上看不清。
 */
export const AgentBadge = memo(function AgentBadge({
  id,
  name,
  size = 18,
}: {
  id?: string;
  name?: string;
  size?: number;
}) {
  const palette = usePalette();
  const mode = useMode();
  if (!id && !name) return null;
  const logo = findAgentLogo(id, name);
  if (logo) {
    const inner = Math.max(8, Math.round(size * ((logo.scale ?? 64) / 100)));
    const fill = isLightAgentColor(logo.color) && mode === 'light' ? '#20242b' : logo.color;
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: Math.max(4, Math.round(size * 0.28)),
          backgroundColor: palette.surface2,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: palette.border,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        {logo.image ? (
          <Image
            source={logo.image}
            style={{ width: inner, height: inner, borderRadius: Math.max(2, inner * 0.16) }}
            resizeMode="contain"
          />
        ) : logo.custom === 'zcode' ? (
          <Svg width={inner} height={inner} viewBox="0 0 24 24">
            <Rect x={1.5} y={1.5} width={21} height={21} rx={6} fill="#F59E0B" />
            <Path
              d="M6.5 7.5h11l-11 9h11"
              stroke="#fff"
              strokeWidth={2.1}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
          </Svg>
        ) : (
          <Svg width={inner} height={inner} viewBox="0 0 24 24">
            <Path d={logo.path} fill={fill} />
          </Svg>
        )}
      </View>
    );
  }
  const key = (id || name || '').toLowerCase();
  const brand =
    FALLBACK_BRANDS[key] ||
    Object.entries(FALLBACK_BRANDS).find(([nameKey]) => key.includes(nameKey))?.[1] || {
      label: (name || id || '?').trim().charAt(0).toUpperCase() || '?',
      color: '#6b7280',
    };
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(5, size * 0.3),
        backgroundColor: brand.color,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text
        style={{
          color: '#fff',
          fontSize: Math.max(8, size * 0.48),
          fontWeight: '800',
        }}
      >
        {brand.label}
      </Text>
    </View>
  );
});

interface DetailItem {
  title: string;
  subtitle?: string;
  text: string;
  /// 可编辑时提供 onSave；kind 决定桌面端走哪条接口。
  kind?: 'note' | 'todo';
  id?: string;
  attachments?: Attachment[];
  onSave?: (text: string) => Promise<void>;
}

const DetailContext = createContext<{ open: (item: DetailItem) => void } | null>(null);

/** Global "read the full text" sheet used by truncated rows across screens. */
export function DetailProvider({ children }: { children: ReactNode }) {
  const palette = usePalette();
  const api = useApi();
  const { show } = useToast();
  const [item, setItem] = useState<DetailItem | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [newFiles, setNewFiles] = useState<PickedAttachment[]>([]);
  const [kept, setKept] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const open = useCallback((next: DetailItem) => {
    setEditing(false);
    setDraft(next.text);
    setNewFiles([]);
    setKept(next.attachments ?? []);
    setCopied(false);
    setError('');
    setItem(next);
  }, []);
  const value = useMemo(() => ({ open }), [open]);

  const copy = async () => {
    if (!item) return;
    try {
      await Clipboard.setStringAsync(item.text);
      // 详情是原生 Modal，根部的 toast 会被盖住：按钮自身也要立刻变成「已复制」。
      setCopied(true);
      show('已复制', 'ok');
      setTimeout(() => setCopied(false), 1600);
    } catch {
      show('复制失败，请长按文本手动复制', 'error');
    }
  };

  const save = async () => {
    const text = draft.trim();
    if (!item?.onSave || !text) return;
    setBusy(true);
    setError('');
    try {
      await item.onSave(text);
      // 附件编辑结果一次性保存：保留的 + 新追加的，删除的通过 keep 过滤掉。
      if (item.id && api) {
        const result = await api.updateAttachments(
          item.id,
          kept.map((file) => file.path),
          newFiles.map((file) => file.path),
        );
        setKept(result.attachments ?? []);
      }
      setItem({ ...item, text });
      setNewFiles([]);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DetailContext.Provider value={value}>
      {children}
      <Sheet visible={!!item} onClose={() => setItem(null)} title={item?.title ?? '详情'}>
        {item?.subtitle ? (
          <Text style={styles.detailSub} numberOfLines={1}>
            {item.subtitle}
          </Text>
        ) : null}
        {editing ? (
          <>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              multiline
              autoFocus
              style={[
                styles.detailInput,
                {
                  color: palette.text,
                  borderColor: palette.border,
                  backgroundColor: palette.surface2,
                },
              ]}
            />
            {item?.id ? (
              <View style={{ marginTop: 10, gap: 8 }}>
                {kept.length > 0 ? (
                  <View style={{ gap: 6 }}>
                    <Text style={{ color: palette.muted, fontSize: 11, fontWeight: '600' }}>
                      已有附件（点 × 删除）
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {kept.map((file) => (
                        <View
                          key={file.path}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            height: 26,
                            paddingHorizontal: 8,
                            borderWidth: 1,
                            borderColor: palette.border,
                            borderRadius: 6,
                          }}
                        >
                          <Ionicons name="document-outline" size={11} color={palette.muted} />
                          <Text
                            numberOfLines={1}
                            style={{ color: palette.text, fontSize: 10.5, maxWidth: 150 }}
                          >
                            {file.name}
                          </Text>
                          <Pressable
                            hitSlop={6}
                            onPress={() =>
                              setKept((prev) => prev.filter((entry) => entry.path !== file.path))
                            }
                          >
                            <Ionicons name="close" size={11} color={palette.faint} />
                          </Pressable>
                        </View>
                      ))}
                    </View>
                  </View>
                ) : null}
                <Text style={{ color: palette.muted, fontSize: 11, fontWeight: '600' }}>
                  追加附件
                </Text>
                <AttachmentPicker value={newFiles} onChange={setNewFiles} />
              </View>
            ) : null}
          </>
        ) : (
          <ScrollView style={{ maxHeight: 460, flexGrow: 1 }} contentContainerStyle={{ paddingBottom: 12 }}>
            <Text style={[styles.detailText, { color: palette.text }]}>{item?.text}</Text>
          </ScrollView>
        )}
        {error ? (
          <Text style={{ color: palette.danger, fontSize: 11.5, marginBottom: 6 }}>{error}</Text>
        ) : null}
        <View style={styles.detailActions}>
          <Pressable
            onPress={() => void copy()}
            style={[
              styles.detailBtn,
              { borderColor: copied ? palette.ok : palette.border },
            ]}
          >
            <Ionicons
              name={copied ? 'checkmark-circle-outline' : 'copy-outline'}
              size={14}
              color={copied ? palette.ok : palette.muted}
            />
            <Text
              style={{
                color: copied ? palette.ok : palette.text,
                fontSize: 12,
                fontWeight: '600',
              }}
            >
              {copied ? '已复制' : '复制'}
            </Text>
          </Pressable>
          {item?.onSave ? (
            <Pressable
              onPress={() => {
                setDraft(item.text);
                setEditing((prev) => !prev);
                setError('');
              }}
              style={[styles.detailBtn, { borderColor: palette.border }]}
            >
              <Ionicons name="create-outline" size={14} color={palette.muted} />
              <Text style={{ color: palette.text, fontSize: 12, fontWeight: '600' }}>
                {editing ? '取消' : '编辑'}
              </Text>
            </Pressable>
          ) : null}
          {editing ? (
            <Pressable
              onPress={() => void save()}
              disabled={busy || !draft.trim()}
              style={[styles.detailBtn, { borderColor: palette.accent, backgroundColor: palette.accent }]}
            >
              <Text style={{ color: palette.accentText, fontSize: 12, fontWeight: '700' }}>
                {busy ? '保存中…' : '保存'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </Sheet>
    </DetailContext.Provider>
  );
}

export function useDetail(): { open: (item: DetailItem) => void } {
  const context = useContext(DetailContext);
  if (!context) throw new Error('useDetail must be used inside DetailProvider');
  return context;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  card: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.lg,
    gap: space.sm,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
  },
  chipText: { fontSize: 10.5, fontWeight: '600' },
  btn: {
    minHeight: 42,
    paddingHorizontal: 16,
    borderRadius: radius.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  btnSmall: { minHeight: 32, paddingHorizontal: 11, borderRadius: radius.sm },
  btnText: { fontSize: 13.5, fontWeight: '600' },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: space.xl,
    marginBottom: space.sm,
    gap: space.md,
  },
  sectionTitle: { fontSize: 16, fontWeight: '700', letterSpacing: 0.1 },
  sectionHint: { fontSize: 11.5, marginTop: 3, lineHeight: 16 },
  stat: {
    flex: 1,
    minWidth: '46%',
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space.md,
    gap: 5,
  },
  statCompact: { minWidth: '46%', padding: 10, gap: 4, borderRadius: radius.md },
  statTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  statLabel: { fontSize: 11, fontWeight: '500' },
  statValue: { fontSize: 21, fontWeight: '700', letterSpacing: -0.3 },
  statFoot: { fontSize: 10.5, lineHeight: 14 },
  fieldLabel: { fontSize: 11.5, fontWeight: '600' },
  input: {
    minHeight: 44,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  empty: { alignItems: 'center', paddingVertical: 34, gap: 8 },
  emptyTitle: { fontSize: 14, fontWeight: '600' },
  emptyHint: { fontSize: 12, textAlign: 'center', lineHeight: 18, paddingHorizontal: 22 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  sheetAvoider: { flex: 1 },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '88%',
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: space.lg,
  },
  sheetHandle: { alignItems: 'center', paddingTop: 10, paddingBottom: 8 },
  sheetBar: { width: 38, height: 4, borderRadius: 2 },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  sheetTitle: { fontSize: 16, fontWeight: '700' },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  loadingText: { fontSize: 12.5 },
  toast: {
    position: 'absolute',
    left: 18,
    right: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: 13,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 14,
    elevation: 8,
  },
  toastText: { flex: 1, fontSize: 12.5, lineHeight: 17 },
  detailSub: { fontSize: 11.5, color: '#8a8a8a', marginBottom: 6 },
  detailText: { fontSize: 13.5, lineHeight: 21 },
  detailInput: {
    minHeight: 120,
    maxHeight: 300,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: 11,
    paddingVertical: 9,
    fontSize: 13.5,
    lineHeight: 21,
    textAlignVertical: 'top',
    marginBottom: 8,
  },
  detailActions: {
    flexDirection: 'row',
    gap: 8,
    paddingTop: 6,
    paddingBottom: 4,
  },
  detailBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    borderWidth: 1,
  },
});
