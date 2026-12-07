// 单一版本来源：一次改动，同步桌面、手机与安装包。
// 用法：node scripts/sync-version.mjs 0.7.7
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const version = (process.argv[2] || "").trim();

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`版本号不合法：${version || "(空)"}，应形如 0.7.7`);
  process.exit(1);
}

const [major, minor, patch] = version.split(".").map(Number);
// Android versionCode 必须单调递增，这里用 major*10000+minor*100+patch。
const versionCode = major * 10000 + minor * 100 + patch;

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(root, rel), "utf8"));
}

function writeJson(rel, data) {
  fs.writeFileSync(path.join(root, rel), JSON.stringify(data, null, 2) + "\n");
  console.log(`updated ${rel}`);
}

function patchText(rel, replace) {
  const file = path.join(root, rel);
  const before = fs.readFileSync(file, "utf8");
  const after = replace(before);
  if (after === before) {
    console.warn(`no change in ${rel}`);
  } else {
    fs.writeFileSync(file, after);
    console.log(`updated ${rel}`);
  }
}

{
  const pkg = readJson("agent-workbench/package.json");
  pkg.version = version;
  writeJson("agent-workbench/package.json", pkg);
}

{
  const conf = readJson("agent-workbench/src-tauri/tauri.conf.json");
  conf.version = version;
  writeJson("agent-workbench/src-tauri/tauri.conf.json", conf);
}

patchText("agent-workbench/src-tauri/Cargo.toml", (text) =>
  text.replace(/^version = "[^"]+"/m, `version = "${version}"`),
);

{
  const pkg = readJson("mobile-app/package.json");
  pkg.version = version;
  writeJson("mobile-app/package.json", pkg);
}

{
  const app = readJson("mobile-app/app.json");
  app.expo.version = version;
  app.expo.android.versionCode = versionCode;
  writeJson("mobile-app/app.json", app);
}

// 已 prebuild 的 Android 工程把版本写死在 build.gradle，也要一起改，
// 否则安装包仍显示旧版本。
patchText("mobile-app/android/app/build.gradle", (text) =>
  text
    .replace(/versionCode\s+\d+/, `versionCode ${versionCode}`)
    .replace(/versionName\s+"[^"]+"/, `versionName "${version}"`),
);

// package-lock 的根版本也应跟随，避免 lockfile 停在 1.0.0。
{
  const rel = "mobile-app/package-lock.json";
  if (fs.existsSync(path.join(root, rel))) {
    const lock = readJson(rel);
    lock.version = version;
    if (lock.packages && lock.packages[""]) lock.packages[""].version = version;
    writeJson(rel, lock);
  }
}

console.log(`\n所有端已同步到 ${version}（Android versionCode ${versionCode}）。`);
