import { useLocalSearchParams, useRouter } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import Constants from 'expo-constants';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState, type ComponentProps } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandMark } from '../components/BrandMark';
import { Btn, Card, Field, Loading, Screen, Sheet, useToast } from '../components/ui';
import { normalizeBaseUrl, parsePairCode, parsePairPayload } from '../lib/api';
import { useApp } from '../lib/store';
import { radius, space } from '../lib/theme';

export default function PairScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ url?: string }>();
  const { pair, loading } = useApp();
  const { show } = useToast();
  // A filled, editable default instead of an empty box. Localhost works over
  // USB (`adb reverse`); on Wi-Fi the user replaces it with the PC's LAN IP.
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:8789');
  const [altUrl, setAltUrl] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [scanner, setScanner] = useState(false);
  const [help, setHelp] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    const direct = params.url;
    if (!direct) return;
    const parsed = parsePairPayload(String(direct));
    if (parsed) {
      if (parsed.urls[0]) setBaseUrl(parsed.urls[0]);
      setPairCode(JSON.stringify(parsed));
    }
  }, [params.url]);

  const connect = async () => {
    setError('');
    setBusy(true);
    try {
      const payload = parsePairCode(pairCode, baseUrl);
      if (!payload) {
        throw new Error('配对码无效：请扫描桌面二维码，或粘贴「复制配对内容」得到的文本');
      }
      if (payload.urls.length === 0) payload.urls = [normalizeBaseUrl(baseUrl)];
      if (altUrl.trim()) {
        const extra = normalizeBaseUrl(altUrl);
        if (!payload.urls.includes(extra)) payload.urls.push(extra);
      }
      await pair(payload);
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
            <Text style={styles.brandSub}>
              Mobile · 桌面工作台遥控器 · v{Constants.expoConfig?.version ?? '—'}
              {Constants.nativeBuildVersion ? ` (${Constants.nativeBuildVersion})` : ''}
            </Text>
          </View>
        </View>

        <Text style={styles.heroTitle}>连接你的工作台</Text>
        <Text style={styles.heroHint}>
          扫描桌面生成的二维码即可配对。请求会签名并加密，中转服务器只能看到密文。
        </Text>

        <Card style={{ marginTop: space.xl, gap: space.lg }}>
          <Field
            label="服务器地址"
            value={baseUrl}
            onChangeText={setBaseUrl}
            placeholder="http://电脑IP:8789"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Field
            label="备用地址（可选）"
            value={altUrl}
            onChangeText={setAltUrl}
            placeholder="Tailscale 组网地址或公网中转地址"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Text style={styles.fieldHint}>
            扫码会自动填入地址；连不上时可在这里补一个组网或中转地址，手机会按顺序自动回退。
          </Text>
          <View style={{ gap: 6 }}>
            <Text style={styles.label}>配对码</Text>
            <Field
              value={pairCode}
              onChangeText={setPairCode}
              placeholder="扫描桌面二维码，或粘贴「复制配对内容」"
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              style={{ minHeight: 76 }}
            />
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
            disabled={busy || !baseUrl.trim() || !pairCode.trim()}
          />
          <Btn
            title="扫描桌面二维码"
            onPress={openScanner}
            variant="ghost"
            icon="qr-code-outline"
          />
          <Btn
            title="怎么远程连接？"
            onPress={() => setHelp(true)}
            variant="ghost"
            icon="help-circle-outline"
          />
        </Card>

        <View style={styles.tips}>
          <Tip icon="shield-checkmark-outline" text="每台手机独立密钥；请求经 HMAC 签名和 AES-256-GCM 加密，中转只转发密文。" />
          <Tip icon="qr-code-outline" text="二维码 30 分钟内有效；过期后必须让桌面重新生成。配对后登录 30 天自动续期，可在桌面单独吊销。" />
          <Tip icon="desktop-outline" text="手机与电脑同一 Wi-Fi 可直接连；远程可用 Tailscale/WireGuard 组网地址；USB 调试可 adb reverse tcp:8789 tcp:8789 后填 http://127.0.0.1:8789。" />
        </View>
      </Screen>

      <Sheet visible={scanner} onClose={() => setScanner(false)} title="扫描桌面二维码">
        <View style={styles.cameraWrap}>
          {permission?.granted ? (
            <CameraView
              style={StyleSheet.absoluteFill}
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={async ({ data }) => {
                const parsed = parsePairPayload(data);
                if (!parsed) {
                  show('不是 Log Trace v2 配对码，请在桌面重新生成', 'error');
                  return;
                }
                setScanner(false);
                setBusy(true);
                setError('');
                try {
                  await pair(parsed);
                  router.replace('/(tabs)');
                } catch (e) {
                  show('配对失败，请重试', 'error');
                  setError(e instanceof Error ? e.message : String(e));
                } finally {
                  setBusy(false);
                }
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

      <Sheet visible={help} onClose={() => setHelp(false)} title="远程连接怎么配？">
        <View style={styles.helpList}>
          <Text style={styles.helpBody}>
            不是所有方式都走局域网：同 Wi-Fi 用第 1 种；相距很远（例如 1000km）用第 2 种最省事，
            没有条件装组网工具时再用第 3 种。
          </Text>
          <Text style={styles.helpTitle}>1. 同一 Wi-Fi（最简单）</Text>
          <Text style={styles.helpBody}>
            桌面开启「局域网访问」，服务器地址填电脑的局域网 IP，例如 http://192.168.1.5:8789。
            只在一个路由器范围内有效，不走公网。
          </Text>
          <Text style={styles.helpTitle}>2. 外地直连、不中转（推荐）</Text>
          <Text style={styles.helpBody}>
            电脑和手机都安装 Tailscale 并登录同一账号；在桌面「手机伴侣 → 组网地址」填电脑的 100.x 地址并保存，
            重新生成二维码，扫码后地址会自动带上。相距 1000km 也适用，流量不经过 Log Trace 中转。
          </Text>
          <Text style={styles.helpTitle}>3. 公网中转</Text>
          <Text style={styles.helpBody}>
            没有公网 IP、也不想装组网工具时使用。在桌面开启公网中转并保存，重新生成二维码；
            中转地址会自动写进配对内容。流量会经过你的服务器，但内容仍是加密的。
          </Text>
          <Text style={styles.helpTitle}>4. USB 调试</Text>
          <Text style={styles.helpBody}>
            仅用于开发调试：电脑执行 adb reverse tcp:8789 tcp:8789，服务器地址保持
            http://127.0.0.1:8789 即可。
          </Text>
        </View>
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
  fieldHint: { color: '#7d7d7d', fontSize: 10.5, lineHeight: 15, marginTop: -2 },
  helpList: { gap: 10, paddingBottom: 8 },
  helpTitle: { color: '#ededed', fontSize: 13, fontWeight: '700' },
  helpBody: { color: '#9a9a9a', fontSize: 12, lineHeight: 18 },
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
