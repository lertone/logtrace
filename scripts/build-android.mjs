// 在无空格的短路径里构建 Android APK。
//
// 项目路径含空格时，CMake/ninja 会把路径压平成 `Log_Trace`，导致
// `mkdir(...): No such file or directory`。这里把 mobile-app 复制到
// `C:\lt-mobile`（可用 LT_MOBILE_STAGE 覆盖），在短路径下构建，再拷回
// mobile-app/dist/LogTrace-<version>-arm64.apk。
//
// 复制和清理走 PowerShell / robocopy：Node 的 fs.cpSync 在长路径 +
// node_modules 场景会直接崩溃。
//
// 用法：node scripts/build-android.mjs
//      npm run apk（在 mobile-app 下）
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const src = path.join(root, "mobile-app");
const version = JSON.parse(
  fs.readFileSync(path.join(src, "app.json"), "utf8"),
).expo.version;
const stage = process.env.LT_MOBILE_STAGE || "C:\\lt-mobile";

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: false,
    ...options,
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  const status = result.status ?? 1;
  const ok = options.allowRobocopy ? status >= 0 && status < 8 : status === 0;
  if (!ok) {
    console.error(`${command} 退出码 ${status}`);
    process.exit(status);
  }
}

function powershell(script, allowRobocopy = false) {
  run("powershell", ["-NoProfile", "-Command", script], { allowRobocopy });
}

console.log(`准备构建 ${version}，短路径：${stage}`);

// 1. 清空并复制。robocopy 能稳定处理 node_modules 的长路径。
powershell(
  `if (Test-Path '${stage}') { Remove-Item '${stage}' -Recurse -Force -ErrorAction SilentlyContinue }; ` +
    `robocopy '${src}' '${stage}' /E ` +
    `/XD '${src}\\.git' '${src}\\.expo' '${src}\\dist' ` +
    `/NFL /NDL /NJH /NJS /R:1 /W:1 | Out-Null`,
  true,
);

// 2. 清掉带旧绝对路径的原生缓存和 autolinking 输出。
powershell(
  `Get-ChildItem '${stage}\\node_modules' -Recurse -Directory -ErrorAction SilentlyContinue | ` +
    `Where-Object { $_.FullName -match '\\\\android\\\\(build|\\.cxx)$' } | ` +
    `ForEach-Object { Remove-Item $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }; ` +
    `Remove-Item '${stage}\\android\\build' -Recurse -Force -ErrorAction SilentlyContinue; ` +
    `Remove-Item '${stage}\\android\\app\\build' -Recurse -Force -ErrorAction SilentlyContinue; ` +
    `Remove-Item '${stage}\\android\\app\\.cxx' -Recurse -Force -ErrorAction SilentlyContinue`,
  true,
);

const gradleArgs = ["assembleRelease", "-PreactNativeArchitectures=arm64-v8a"];
if (process.platform === "win32") {
  // .bat files cannot be spawned directly on Windows (EINVAL).
  run("cmd", ["/c", "gradlew.bat", ...gradleArgs], {
    cwd: path.join(stage, "android"),
  });
} else {
  run("./gradlew", gradleArgs, { cwd: path.join(stage, "android") });
}

const apk = path.join(
  stage,
  "android",
  "app",
  "build",
  "outputs",
  "apk",
  "release",
  "app-release.apk",
);
if (!fs.existsSync(apk)) {
  console.error(`找不到构建产物：${apk}`);
  process.exit(1);
}
const outDir = path.join(src, "dist");
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `LogTrace-${version}-arm64.apk`);
fs.copyFileSync(apk, out);
console.log(`\nAPK 已生成：${out}`);

if (process.env.LT_KEEP_STAGE !== "1") {
  powershell(`Remove-Item '${stage}' -Recurse -Force -ErrorAction SilentlyContinue`);
  console.log("已清理临时目录。");
}
