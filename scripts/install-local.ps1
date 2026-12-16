# 把刚构建好的 NSIS 安装包静默覆盖安装到本机，并重启 Log Trace。
# 用法（在仓库根目录或 agent-workbench 下）：npm run install:local
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$tauri = Join-Path $root 'agent-workbench\src-tauri'
$conf = Get-Content (Join-Path $tauri 'tauri.conf.json') -Raw | ConvertFrom-Json
$version = $conf.version
$installer = Join-Path $tauri "target\release\bundle\nsis\Log Trace_${version}_x64-setup.exe"
if (-not (Test-Path -LiteralPath $installer)) {
  throw "找不到安装包：$installer（请先运行 npm run tauri build）"
}

$installedDir = Join-Path $env:LOCALAPPDATA 'Log Trace'
$installedExe = Join-Path $installedDir 'Log Trace.exe'

# 1. 关闭正在运行的 Log Trace
Get-Process -Name 'Log Trace', 'LogTrace' -ErrorAction SilentlyContinue | ForEach-Object {
  try {
    Stop-Process -Id $_.Id -Force -ErrorAction Stop
  } catch {
    throw "无法结束 Log Trace（PID $($_.Id)），请先从托盘退出，或确认它不是以管理员身份运行"
  }
}
Start-Sleep -Seconds 1

# 2. 静默覆盖安装
$install = Start-Process -FilePath $installer -ArgumentList '/S' -PassThru -Wait
if ($install.ExitCode -ne 0) {
  throw "安装失败，退出码 $($install.ExitCode)"
}
if (-not (Test-Path -LiteralPath $installedExe)) {
  throw "安装完成但找不到 $installedExe"
}

# 3. 校验装好的版本
$file = Get-Item -LiteralPath $installedExe
$installedVersion = $file.VersionInfo.FileVersion
if ($installedVersion -ne $version) {
  throw "安装后版本不一致：$installedVersion != $version"
}
Write-Output "已安装：$installedExe"
Write-Output ("版本 $installedVersion | {0:N0} 字节 | 构建时间 {1}" -f $file.Length, $file.LastWriteTime.ToString('yyyy-MM-dd HH:mm:ss'))

# 4. 重新启动安装版：通过 explorer 启动，脱离当前终端进程树，
#    也避免管理员终端把新版又带成高权限进程（会导致下次安装卡权限）
Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $installedExe + '"')
Start-Sleep -Seconds 2
$alive = Get-Process -Name 'Log Trace' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($alive) {
  Write-Output "已重新启动 Log Trace（PID $($alive.Id)）"
} else {
  Write-Output '安装完成，但重启 Log Trace 失败；请手动双击桌面快捷方式'
}
