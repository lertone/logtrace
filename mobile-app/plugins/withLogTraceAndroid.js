const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Android packaging tweaks that must survive `expo prebuild`.
 *
 * 1. Keep a stable debug signing key so an upgraded APK installs over the
 *    previous one instead of failing with a signature mismatch.
 * 2. Allow plain HTTP on the LAN (the companion protocol is already
 *    end-to-end encrypted).
 * 3. Only when the official relay is configured at build time (CI secrets),
 *    trust its private CA and pin its public key. The public repository
 *    contains no server address, port or certificate.
 * 4. Copy the custom native sources (quick capture dialog, widget click
 *    handling, widget-click headless bridge) from plugins/native/android so
 *    `expo prebuild` / CI reproduces the same APK as a local build.
 */
function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(source, target);
    else fs.copyFileSync(source, target);
  }
}

const QUICK_CAPTURE_ACTIVITY = {
  $: {
    'android:name': '.QuickCaptureActivity',
    'android:exported': 'true',
    'android:excludeFromRecents': 'true',
    'android:launchMode': 'singleTop',
    'android:theme': '@style/QuickCaptureTheme',
    'android:windowSoftInputMode': 'adjustResize',
  },
  'intent-filter': [
    {
      action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
      category: [
        { $: { 'android:name': 'android.intent.category.DEFAULT' } },
        { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
      ],
      data: [{ $: { 'android:scheme': 'logtrace-quick', 'android:host': 'capture' } }],
    },
  ],
};

function withLogTraceAndroid(config) {
  config = withAndroidManifest(config, (config) => {
    // 允许 App 内下载新版本 APK 后拉起系统安装器（用户仍需在系统界面确认安装）。
    const manifest = config.modResults.manifest;
    manifest['uses-permission'] = manifest['uses-permission'] ?? [];
    if (
      !manifest['uses-permission'].some(
        (item) => item.$?.['android:name'] === 'android.permission.REQUEST_INSTALL_PACKAGES',
      )
    ) {
      manifest['uses-permission'].push({
        $: { 'android:name': 'android.permission.REQUEST_INSTALL_PACKAGES' },
      });
    }
    const application = config.modResults.manifest.application?.[0];
    if (application) {
      application.$['android:networkSecurityConfig'] = '@xml/network_security_config';
      application.activity = application.activity ?? [];
      const exists = application.activity.some(
        (item) => item.$?.['android:name'] === '.QuickCaptureActivity',
      );
      if (!exists) application.activity.push(QUICK_CAPTURE_ACTIVITY);
      // 退到后台时用前台保活服务继续接收任务结束通知（需要 dataSync 前台服务权限）。
      for (const perm of [
        'android.permission.FOREGROUND_SERVICE',
        'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
      ]) {
        if (!manifest['uses-permission'].some((item) => item.$?.['android:name'] === perm)) {
          manifest['uses-permission'].push({ $: { 'android:name': perm } });
        }
      }
      application.service = application.service ?? [];
      const hasSyncService = application.service.some(
        (item) => item.$?.['android:name'] === '.BackgroundSyncService',
      );
      if (!hasSyncService) {
        application.service.push({
          $: {
            'android:name': '.BackgroundSyncService',
            'android:foregroundServiceType': 'dataSync',
            'android:exported': 'false',
          },
        });
      }
    }
    return config;
  });

  config = withDangerousMod(config, [
    'android',
    async (config) => {
      const root = config.modRequest.platformProjectRoot;
      const res = path.join(root, 'app', 'src', 'main', 'res');
      const raw = path.join(res, 'raw');
      const xml = path.join(res, 'xml');
      fs.mkdirSync(raw, { recursive: true });
      fs.mkdirSync(xml, { recursive: true });

      // 自定义原生源码：放在最后覆盖库生成的默认 LogTraceWidget.java。
      // 注意：Expo 的 mod 后注册先执行，本插件在 app.json 中位于
      // react-native-android-widget 之前，所以这里会在库之后写入。
      const nativeRoot = path.join(__dirname, 'native', 'android');
      if (fs.existsSync(nativeRoot)) {
        copyTree(
          path.join(nativeRoot, 'java'),
          path.join(root, 'app', 'src', 'main', 'java'),
        );
        copyTree(path.join(nativeRoot, 'res'), res);
      }

      const stableKey = path.join(
        config.modRequest.projectRoot,
        'certs',
        'logtrace-debug.keystore',
      );
      if (fs.existsSync(stableKey)) {
        fs.copyFileSync(stableKey, path.join(root, 'app', 'debug.keystore'));
      }

      const caBase64 = (process.env.LOGTRACE_RELAY_CA_B64 || '').trim();
      const relayHost = (process.env.LOGTRACE_RELAY_HOST || '').trim();
      const pin = (process.env.LOGTRACE_RELAY_PIN || '').trim();

      if (caBase64 && relayHost) {
        fs.writeFileSync(
          path.join(raw, 'logtrace_ca.pem'),
          Buffer.from(caBase64, 'base64'),
        );
        fs.writeFileSync(
          path.join(xml, 'network_security_config.xml'),
          `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
      <certificates src="@raw/logtrace_ca" />
    </trust-anchors>
  </base-config>
  <domain-config cleartextTrafficPermitted="false">
    <domain includeSubdomains="false">${relayHost}</domain>
    <trust-anchors>
      <certificates src="system" />
      <certificates src="@raw/logtrace_ca" />
    </trust-anchors>${
      pin
        ? `
    <pin-set expiration="2029-12-31">
      <pin digest="SHA-256">${pin}</pin>
    </pin-set>`
        : ''
    }
  </domain-config>
</network-security-config>
`,
        );
      } else {
        fs.writeFileSync(
          path.join(xml, 'network_security_config.xml'),
          `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true">
    <trust-anchors>
      <certificates src="system" />
    </trust-anchors>
  </base-config>
</network-security-config>
`,
        );
      }
      return config;
    },
  ]);

  return config;
}

module.exports = withLogTraceAndroid;
