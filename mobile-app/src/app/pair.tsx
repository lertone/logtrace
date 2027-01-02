import { useLocalSearchParams, useRouter } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import Constants from 'expo-constants';
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { Text } from '../components/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BrandMark } from '../components/BrandMark';
import { Btn, Card, Field, Loading, Screen, Sheet, useToast } from '../components/ui';
import { normalizeBaseUrl, parsePairCode, parsePairPayload } from '../lib/api';
import { useActions, useLoading } from '../lib/store';
import { radius, space } from '../lib/theme';

function linkKind(url: string): string {
  if (!url) return '未填写';
  const host = url
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .split(':')[0];
  if (host === '127.0.0.1' || host === 'localhost') return 'USB / 本机';
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return '局域网';
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return '组网';
  // 公共中继地址带 /v1/room/ 房间路径（旧版为 workers.dev），其余 https 视为自建中继。
  return url.includes('workers.dev') || url.includes('/v1/room/') ? '公共中继' : '自建中继';
}

export default function PairScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ url?: string }>();
  const { pair } = useActions();
  const loading = useLoading();
  const { show } = useToast();
  // A filled, editable default instead of an empty box. Localhost works over
  // USB (`adb reverse`); on Wi-Fi the user replaces it with the PC's LAN IP.
  // 手机不能用 127.0.0.1 访问电脑，默认留空，避免新用户对着回环地址反复失败。
  const [baseUrl, setBaseUrl] = useState('');
  const [altUrl, setAltUrl] = useState('');
  const [pairCode, setPairCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [scanner, setScanner] = useState(false);
  const [help, setHelp] = useState(false);
  const [method, setMethod] = useState<'scan' | 'lan' | 'relay' | 'network'>('scan');
  const [manual, setManual] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const insets = useSafeAreaInsets();

  const parsedUrls = (() => {
    try {
      return parsePairPayload(pairCode)?.urls ?? [];
    } catch {
      return [];
    }
  })();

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
      // 手动填写的地址就是主地址：配对码里即使带了局域网地址，也不能把用户填的中继挤到后面。
      if (baseUrl.trim()) {
        const primary = normalizeBaseUrl(baseUrl);
        payload.urls = [primary, ...payload.urls.filter((url) => url !== primary)];
      }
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
      {/* 四选一 + 主/备地址 + 配对码在小屏上会超过一屏，必须能滚动，否则「连接工作台」在屏幕外点不到。 */}
      <Screen>
        <View style={[styles.brand, { marginTop: insets.top + 18 }]}>
          <BrandMark size={44} surface="#202020" bars="#ededed" />
          <View style={{ flex: 1 }}>
            <Text style={styles.brandTitle}>Log Trace</Text>
            <Text style={styles.brandSub}>
              Remote · v{Constants.expoConfig?.version ?? '—'}
            </Text>
          </View>
          <Pressable
            onPress={() => setHelp(true)}
            hitSlop={10}
            style={styles.helpBtn}
            accessibilityLabel="连接帮助"
          >
            <Ionicons name="help" size={17} color="#cfcfcf" />
          </Pressable>
        </View>

        <Text style={styles.heroTitle}>连接工作台</Text>
        <Text style={styles.heroHint}>扫码配对，请求全程加密。</Text>

        <Card style={{ marginTop: space.xl, gap: space.lg }}>
          <View style={{ gap: 8 }}>
            <Text style={styles.label}>连接方式</Text>
            <View style={styles.methodRow}>
              {(
                [
                  { id: 'scan', label: '扫码', hint: '推荐' },
                  { id: 'lan', label: '局域网', hint: '同 Wi-Fi' },
                  { id: 'relay', label: '公共中继', hint: '异地免配置' },
                  { id: 'network', label: '自建 / 组网', hint: '自己的线路' },
                ] as const
              ).map((item) => {
                const active = method === item.id;
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => {
                      setMethod(item.id);
                      if (item.id === 'scan') setManual(false);
                    }}
                    style={[
                      styles.methodChip,
                      {
                        backgroundColor: active ? '#ededed' : 'rgba(255,255,255,0.06)',
                        borderColor: active ? '#ededed' : 'rgba(255,255,255,0.16)',
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.methodLabel,
                        { color: active ? '#111111' : '#cfcfcf' },
                      ]}
                    >
                      {item.label}
                    </Text>
                    <Text
                      style={[
                        styles.methodHint,
                        { color: active ? '#4a4a4a' : '#8a8a8a' },
                      ]}
                    >
                      {item.hint}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.methodDesc}>
              {method === 'scan'
                ? '桌面「设置 → 手机配对」生成二维码，扫一次即可。二维码里已经带上局域网、公共中继和组网地址，手机会自动挑能用的。'
                : method === 'lan'
                  ? '同一个路由器下最快。地址填电脑的局域网 IP 加端口，端口以桌面「手机配对 → 局域网」里显示的为准（默认 8789）。'
                  : method === 'relay'
                    ? '异地、不想配置任何东西：直接点下面的「扫描桌面二维码」即可，公共中继地址会自动带上并完成配对；也可以手动粘贴中继地址和配对码。中继只转发密文，但电脑必须开着。'
                    : '自己有中继服务器，或两台设备都装了 Tailscale / WireGuard：粘贴自建中继地址，或 100.x 组网地址。'}
            </Text>
          </View>

          {method === 'scan' && !manual ? (
            <>
              <Btn
                title="扫描桌面二维码"
                onPress={openScanner}
                icon="qr-code-outline"
              />
              <Btn
                title="粘贴配对码"
                onPress={() => setManual(true)}
                variant="ghost"
                icon="clipboard-outline"
              />
              <Text style={styles.methodDesc}>
                两种方式等价：扫码只是把配对码自动填进去。手动就在电脑点「复制配对码」，
                整段粘贴到下一页（保留 { } 原样）。
              </Text>
            </>
          ) : (
            <>
              {method === 'relay' ? (
                <View style={{ gap: 8 }}>
                  <Btn
                    title="扫描桌面二维码（自动带公共中继）"
                    onPress={openScanner}
                    icon="qr-code-outline"
                  />
                  <Text style={styles.methodDesc}>
                    推荐用扫码：桌面点「生成配对二维码（含公共中继）」，手机扫一下就直接连上，
                    地址和配对码都不用手填。下面手动粘贴只是备用方式。
                  </Text>
                  <View style={styles.dividerRow}>
                    <View style={styles.dividerLine} />
                    <Text style={styles.dividerText}>或手动填写</Text>
                    <View style={styles.dividerLine} />
                  </View>
                </View>
              ) : null}
              <Field
                label={
                  method === 'lan'
                    ? '电脑局域网地址'
                    : method === 'relay'
                      ? '公共中继地址'
                      : method === 'network'
                        ? '自建中继 / 组网地址'
                        : '服务器地址'
                }
                value={baseUrl}
                onChangeText={setBaseUrl}
                placeholder={
                  method === 'lan'
                    ? 'http://192.168.1.5:8789'
                    : method === 'relay'
                      ? 'https://…/v1/room/…'
                      : method === 'network'
                        ? 'https://自己的中继/v1/room/… 或 http://100.x.x.x:8789'
                        : 'http://192.168.1.5:8789 或 https://…/v1/room/…'
                }
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
              />
              {method !== 'scan' || manual ? (
                <Field
                  label="备用地址（可选）"
                  value={altUrl}
                  onChangeText={setAltUrl}
                  placeholder="另一个方式拿到的地址，主地址连不上时按顺序尝试"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                />
              ) : null}
              <View style={{ gap: 6 }}>
                <Text style={styles.label}>配对码</Text>
                <Field
                  value={pairCode}
                  onChangeText={setPairCode}
                  placeholder="桌面点「复制配对码」，整段粘贴（保留 { } 原样）"
                  autoCapitalize="none"
                  autoCorrect={false}
                  multiline
                  style={{ minHeight: 76 }}
                />
              </View>
              {parsedUrls.length > 0 ? (
                <View style={{ gap: 4 }}>
                  <Text style={styles.label}>配对码里包含的地址</Text>
                  {parsedUrls.map((url) => (
                    <Text key={url} style={styles.urlLine} numberOfLines={1}>
                      [{linkKind(url)}] {url}
                    </Text>
                  ))}
                </View>
              ) : null}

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
              {method === 'scan' && manual ? (
                <Pressable onPress={() => setManual(false)} hitSlop={8}>
                  <Text style={styles.scanFallback}>返回扫码</Text>
                </Pressable>
              ) : null}
            </>
          )}
        </Card>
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
            四种方式按「要不要中转」区分：同一路由器走局域网；异地优先用公共中继（零配置）；
            有自己的服务器用自建中继；装了 Tailscale / WireGuard 可以走组网直连。
          </Text>
          <Text style={styles.helpTitle}>1. 扫码（推荐）</Text>
          <Text style={styles.helpBody}>
            桌面「设置 → 手机配对」生成二维码，扫一次即可。二维码里按「局域网 → 组网 → 公共中继」
            顺序带上全部地址，手机连不上会自动换下一个。
          </Text>
          <Text style={styles.helpTitle}>2. 局域网（同 Wi-Fi）</Text>
          <Text style={styles.helpBody}>
            桌面开启「允许局域网」，手机填电脑的局域网 IP，例如 http://192.168.1.5:8789。
            只在一个路由器范围内有效，不走公网，延迟最低。
          </Text>
          <Text style={styles.helpTitle}>3. 公共中继（异地免配置）</Text>
          <Text style={styles.helpBody}>
            内置的官方中转，不用公网 IP、不用装组网工具。桌面扫码配对会自动带上，
            也可以「复制中继地址」后粘贴到手机，形如 https://…/v1/room/…。
            流量经过中继但内容是密文；电脑必须开着。
          </Text>
          <Text style={styles.helpTitle}>4. 自建中继 / 组网直连</Text>
          <Text style={styles.helpBody}>
            自建：把 relay-worker 部署到自己的 Cloudflare 账号，或用自己的服务器做中转，地址填自己的。
            组网：电脑和手机都装 Tailscale 并登录同一账号，填电脑的 100.x 地址（端口 8789），
            流量不经过任何中转。
          </Text>
          <Text style={styles.helpTitle}>5. USB 调试</Text>
          <Text style={styles.helpBody}>
            仅用于开发调试：电脑执行 adb reverse tcp:8789 tcp:8789，服务器地址保持
            http://127.0.0.1:8789 即可。
          </Text>
        </View>
      </Sheet>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  brand: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  brandTitle: { color: '#ededed', fontSize: 17, fontWeight: '700' },
  brandSub: { color: '#8a8a8a', fontSize: 11, marginTop: 2 },
  helpBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.07)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
  },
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
  methodRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  methodChip: {
    flexGrow: 1,
    flexBasis: '47%',
    borderRadius: radius.md,
    borderWidth: 1,
    paddingVertical: 8,
    alignItems: 'center',
    gap: 2,
  },
  methodLabel: { fontSize: 12.5, fontWeight: '700' },
  methodHint: { fontSize: 9.5 },
  methodDesc: { color: '#8a8a8a', fontSize: 11, lineHeight: 17 },
  scanFallback: {
    color: '#9a9a9a',
    fontSize: 11,
    textAlign: 'center',
    textDecorationLine: 'underline',
  },
  urlLine: { color: '#8a8a8a', fontSize: 10 },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginVertical: 2 },
  dividerLine: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: 'rgba(255,255,255,0.14)' },
  dividerText: { color: '#7d7d7d', fontSize: 10.5 },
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
