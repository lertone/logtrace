import { Ionicons } from '@expo/vector-icons';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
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
import { Text } from './Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useApp } from '../lib/store';
import { radius, space, fontScaleFor } from '../lib/theme';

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
  const { palette } = useApp();
  const insets = useSafeAreaInsets();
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
        { paddingBottom: 120 + insets.bottom },
        padded && { paddingHorizontal: space.lg },
      ]}
      keyboardShouldPersistTaps="handled"
      stickyHeaderIndices={stickyHeaderIndices}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={Boolean(refreshing)}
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
  const { palette } = useApp();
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
  const { palette } = useApp();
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
  const { palette } = useApp();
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
  const { palette } = useApp();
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
  const { palette } = useApp();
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
          compact && { fontSize: 16, letterSpacing: -0.2 },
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
  const { palette, appearance } = useApp();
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
  const { palette } = useApp();
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={30} color={palette.faint} />
      <Text style={[styles.emptyTitle, { color: palette.text }]}>{title}</Text>
      {hint ? <Text style={[styles.emptyHint, { color: palette.muted }]}>{hint}</Text> : null}
    </View>
  );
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
  const { palette } = useApp();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={[styles.backdrop, { backgroundColor: palette.overlay }]} onPress={onClose} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.sheetAvoider}
        pointerEvents="box-none"
      >
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.bgElev,
              borderColor: palette.border,
              paddingBottom: Math.max(insets.bottom, 14),
            },
          ]}
        >
          <View style={styles.sheetHandle}>
            <View style={[styles.sheetBar, { backgroundColor: palette.borderStrong }]} />
          </View>
          <View style={styles.sheetHead}>
            <Text style={[styles.sheetTitle, { color: palette.text }]}>{title}</Text>
            <Pressable onPress={onClose} hitSlop={10}>
              <Ionicons name="close" size={20} color={palette.muted} />
            </Pressable>
          </View>
          {children}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function Loading({ label = '正在连接桌面端…' }: { label?: string }) {
  const { palette } = useApp();
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={palette.accent} />
      <Text style={[styles.loadingText, { color: palette.muted }]}>{label}</Text>
    </View>
  );
}

export function Divider() {
  const { palette } = useApp();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: palette.border }} />;
}

type ToastTone = 'ok' | 'error' | 'info';
interface ToastValue {
  show: (message: string, tone?: ToastTone) => void;
}

const ToastContext = createContext<ToastValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { palette } = useApp();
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

const AGENT_BRANDS: Record<string, { label: string; color: string }> = {
  'claude-code': { label: 'C', color: '#d97757' },
  claude: { label: 'C', color: '#d97757' },
  codex: { label: 'X', color: '#10a37f' },
  'copilot-cli': { label: 'G', color: '#7c3aed' },
  copilot: { label: 'G', color: '#7c3aed' },
  cursor: { label: '⌘', color: '#3b82f6' },
  'trae-cn': { label: 'T', color: '#2f9e6f' },
  trae: { label: 'T', color: '#2f9e6f' },
  'log trace': { label: 'L', color: '#3f3f46' },
  logtrace: { label: 'L', color: '#3f3f46' },
  qoder: { label: 'Q', color: '#f59e0b' },
  'qoder-cn': { label: 'Q', color: '#f59e0b' },
  workbuddy: { label: 'W', color: '#8b5cf6' },
  opencode: { label: 'O', color: '#ef4444' },
  'minimax-code': { label: 'M', color: '#e11d48' },
  minimax: { label: 'M', color: '#e11d48' },
  doubao: { label: 'D', color: '#2563eb' },
  gemini: { label: '✦', color: '#4285f4' },
  'gemini-cli': { label: '✦', color: '#4285f4' },
  qwen: { label: 'Qw', color: '#615ced' },
  'qwen-code': { label: 'Qw', color: '#615ced' },
  cine: { label: 'C', color: '#0ea5e9' },
  cindy: { label: 'C', color: '#0ea5e9' },
};

/** Small branded square so Agent-authored rows are recognisable at a glance. */
export function AgentBadge({
  id,
  name,
  size = 18,
}: {
  id?: string;
  name?: string;
  size?: number;
}) {
  if (!id && !name) return null;
  const key = (id || name || '').toLowerCase();
  const brand =
    AGENT_BRANDS[key] ||
    Object.entries(AGENT_BRANDS).find(([nameKey]) => key.includes(nameKey))?.[1] || {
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
}

interface DetailItem {
  title: string;
  subtitle?: string;
  text: string;
}

const DetailContext = createContext<{ open: (item: DetailItem) => void } | null>(null);

/** Global "read the full text" sheet used by truncated rows across screens. */
export function DetailProvider({ children }: { children: ReactNode }) {
  const [item, setItem] = useState<DetailItem | null>(null);
  const open = useCallback((next: DetailItem) => setItem(next), []);
  const value = useMemo(() => ({ open }), [open]);
  return (
    <DetailContext.Provider value={value}>
      {children}
      <Sheet visible={!!item} onClose={() => setItem(null)} title={item?.title ?? '详情'}>
        {item?.subtitle ? (
          <Text style={styles.detailSub} numberOfLines={1}>
            {item.subtitle}
          </Text>
        ) : null}
        <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ paddingBottom: 12 }}>
          <Text style={styles.detailText}>{item?.text}</Text>
        </ScrollView>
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
  statCompact: { minWidth: 0, padding: 9, gap: 3, borderRadius: radius.md },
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
  sheetHandle: { alignItems: 'center', paddingTop: 8, paddingBottom: 4 },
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
});
