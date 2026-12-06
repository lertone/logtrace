import { useLocalSearchParams, useRouter } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState, type ComponentProps } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandMark } from '../components/BrandMark';
import { Btn, Card, Field, Loading, Screen, Sheet, useToast } from '../components/ui';
import { parsePairPayload } from '../lib/api';
import { useApp } from '../lib/store';
import { radius, space } from '../lib/theme';

export default function PairScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ base?: string; token?: string; url?: string }>();
  const { pair, loading } = useApp();
  const { show } = useToast();
  const [baseUrl, setBaseUrl] = useState('https://139.196.193.188:8443');
  const [token, setToken] = useState('');
  const [hidden, setHidden] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [scanner, setScanner] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    const direct = params.url;
    if (direct) {
      const parsed = parsePairPayload(String(direct));
      if (parsed) {
        setBaseUrl(parsed.baseUrl);
        setToken(parsed.token);
      }
      return;
    }
    if (params.base && params.token) {
      setBaseUrl(String(params.base));
      setToken(String(params.token));
    }
  }, [params.base, params.token, params.url]);

  const connect = async () => {
    setError('');
    setBusy(true);
    try {
      await pair(baseUrl, token);
      router.replace('/(tabs)');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const openScanner = async () => {
    if (!permission?.granted) {
      const next = await requestPermission();
      if (!next.granted) {
        show('需要相机权限才能扫码', 'error');
        return;
      }
    }
    setScanner(true);
  };

  if (loading) return <Loading label="正在读取配对信息…" />;

  return (
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Screen>
        <View style={[styles.brand, { marginTop: insets.top + 18 }]}>
          <BrandMark size={44} surface="#202020" bars="#ededed" />
          <View>
            <Text style={styles.brandTitle}>Log Trace</Text>
            <Text style={styles.brandSub}>Mobile · 桌面工作台遥控器</Text>
          </View>
        </View>

        <Text style={styles.heroTitle}>连接你的工作台</Text>
        <Text style={styles.heroHint}>
          通过你的服务器中转，读取项目、待办、审批和用量；操作仍由电脑上的 Log Trace 执行。
        </Text>

        <Card style={{ marginTop: space.xl, gap: space.lg }}>
          <Field
            label="服务器地址"
            value={baseUrl}
            onChangeText={setBaseUrl}
            placeholder="https://139.196.193.188:8443"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <View style={{ gap: 6 }}>
            <Text style={styles.label}>配对令牌</Text>
            <View style={styles.tokenRow}>
              <Field
                value={token}
                onChangeText={setToken}
                placeholder="从桌面 设置 → 手机与配对 复制"
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry={hidden}
                style={{ flex: 1 }}
              />
              <Pressable
                onPress={() => setHidden((value) => !value)}
                style={styles.eye}
                hitSlop={8}
              >
                <Ionicons
                  name={hidden ? 'eye-off-outline' : 'eye-outline'}
                  size={18}
                  color="#8a8a8a"
                />
              </Pressable>
            </View>
          </View>

          {error ? (
            <View style={styles.error}>
              <Ionicons name="alert-circle" size={15} color="#e56a5b" />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <Btn
            title={busy ? '连接中…' : '连接工作台'}
            onPress={connect}
            disabled={busy || !baseUrl.trim() || !token.trim()}
          />
          <Btn
            title="扫描桌面二维码"
            onPress={openScanner}
            variant="ghost"
            icon="qr-code-outline"
          />
        </Card>

        <View style={styles.tips}>
          <Tip icon="shield-checkmark-outline" text="令牌只保存在手机安全存储；服务器只转发，不落盘账本。" />
          <Tip icon="wifi-outline" text="同一 Wi-Fi 可填 http://电脑局域网IP:8789；外网走服务器 8443。" />
          <Tip icon="desktop-outline" text="电脑上的 Log Trace 必须保持运行，并且 SSH 中转在线。" />
        </View>
      </Screen>

      <Sheet visible={scanner} onClose={() => setScanner(false)} title="扫描桌面二维码">
        <View style={styles.cameraWrap}>
          {permission?.granted ? (
            <CameraView
              style={StyleSheet.absoluteFill}
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={({ data }) => {
                const parsed = parsePairPayload(data);
                if (!parsed) {
                  show('不是 Log Trace 配对码', 'error');
                  return;
                }
                setBaseUrl(parsed.baseUrl);
                setToken(parsed.token);
                setScanner(false);
                show('已识别配对信息', 'ok');
              }}
            />
          ) : (
            <View style={styles.cameraFallback}>
              <Text style={styles.cameraHint}>需要相机权限</Text>
              <Btn title="授权相机" onPress={requestPermission} small />
            </View>
          )}
          <View style={styles.cameraFrame} />
        </View>
        <Text style={styles.cameraFoot}>把桌面生成的配对二维码放进框内</Text>
      </Sheet>
    </KeyboardAvoidingView>
  );
}

function Tip({ icon, text }: { icon: ComponentProps<typeof Ionicons>['name']; text: string }) {
  return (
    <View style={styles.tip}>
      <Ionicons name={icon} size={15} color="#7d7d7d" />
      <Text style={styles.tipText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  brand: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  brandTitle: { color: '#ededed', fontSize: 17, fontWeight: '700' },
  brandSub: { color: '#8a8a8a', fontSize: 11, marginTop: 2 },
  heroTitle: { color: '#ededed', fontSize: 27, fontWeight: '800', marginTop: 36, letterSpacing: -0.6 },
  heroHint: { color: '#9a9a9a', fontSize: 13, lineHeight: 20, marginTop: 8 },
  label: { color: '#9a9a9a', fontSize: 11.5, fontWeight: '600' },
  tokenRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  eye: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: '#202020',
    alignItems: 'center',
    justifyContent: 'center',
  },
  error: {
    flexDirection: 'row',
    gap: 7,
    alignItems: 'flex-start',
    backgroundColor: 'rgba(229,106,91,0.12)',
    borderRadius: radius.md,
    padding: 10,
  },
  errorText: { color: '#e56a5b', fontSize: 12, flex: 1, lineHeight: 17 },
  tips: { marginTop: 26, gap: 12, paddingHorizontal: 4 },
  tip: { flexDirection: 'row', gap: 9, alignItems: 'flex-start' },
  tipText: { color: '#7d7d7d', fontSize: 11.5, lineHeight: 17, flex: 1 },
  cameraWrap: {
    height: 330,
    borderRadius: radius.lg,
    overflow: 'hidden',
    backgroundColor: '#000',
    marginTop: 8,
  },
  cameraFallback: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  cameraHint: { color: '#bbb', fontSize: 12 },
  cameraFrame: {
    position: 'absolute',
    left: '14%',
    right: '14%',
    top: '18%',
    bottom: '18%',
    borderWidth: 1.5,
    borderColor: 'rgba(230,230,230,0.85)',
    borderRadius: 18,
  },
  cameraFoot: { color: '#8a8a8a', fontSize: 11.5, textAlign: 'center', paddingVertical: 12 },
});
