const { withAndroidManifest, withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

/**
 * Trust a self-signed relay CA on Android.
 * Replace `certs/logtrace-ca.crt` and the domain below with your own server.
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
    <domain includeSubdomains="false">your-server.example.com</domain>
    <trust-anchors>
      <certificates src="system" />
      <certificates src="@raw/logtrace_ca" />
    </trust-anchors>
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
