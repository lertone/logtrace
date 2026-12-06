const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const PIN = 'UvRRZxSiP0Gt1uR2QZ6Xjdv98T74HiFkwohMUtuyffw=';

/**
 * Trust the Log Trace server CA and pin its public key on Android.
 * Expo Go cannot apply this; a development/standalone build must be used.
 */
function withLogTracePinning(config) {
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
      // `expo prebuild` regenerates a random debug keystore, which makes the
      // next APK un-installable over the previous one (signature mismatch).
      // Restore a stable local signing key so version updates install cleanly.
      const stableKey = path.join(
        config.modRequest.projectRoot,
        'certs',
        'logtrace-debug.keystore',
      );
      if (fs.existsSync(stableKey)) {
        fs.copyFileSync(stableKey, path.join(root, 'app', 'debug.keystore'));
      }
      fs.copyFileSync(
        path.join(config.modRequest.projectRoot, 'certs', 'logtrace-ca.crt'),
        path.join(raw, 'logtrace_ca.pem'),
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
    <domain includeSubdomains="false">139.196.193.188</domain>
    <trust-anchors>
      <certificates src="system" />
      <certificates src="@raw/logtrace_ca" />
    </trust-anchors>
    <pin-set expiration="2029-12-31">
      <pin digest="SHA-256">${PIN}</pin>
    </pin-set>
  </domain-config>
</network-security-config>
`,
      );
      return config;
    },
  ]);

  return config;
}

module.exports = withLogTracePinning;
