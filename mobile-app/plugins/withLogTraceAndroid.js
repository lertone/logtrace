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
 */
function withLogTraceAndroid(config) {
  config = withAndroidManifest(config, (config) => {
    const application = config.modResults.manifest.application?.[0];
    if (application) {
      application.$['android:networkSecurityConfig'] = '@xml/network_security_config';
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
