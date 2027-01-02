param(
  [Parameter(Mandatory = $true)][ValidateSet("capture", "fill", "fill_tab", "submit", "enter")][string]$Action,
  [Parameter(Mandatory = $true)][string]$ProcName,
  [Parameter(Mandatory = $true)][string]$OutFile,
  [string]$TitleHint = "",
  [string]$TextFile = "",
  [string]$X = "0",
  [string]$Y = "0"
)

# Log Trace: 视觉派单辅助脚本（不依赖 UI Automation）。
# capture: 截取目标窗口画面，供视觉模型定位输入框/发送按钮；
# fill: 按归一化坐标点击输入框、粘贴任务文字并截图；
# submit: 点击视觉定位到的发送按钮并截图；
# enter: 点击输入框后按 Enter 发送并截图（视觉找不到可信发送按钮时的兜底）。
# 输出保持纯 ASCII 的 RESULT=... 行，由 Rust 侧解析。
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LtVision {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
}
"@
[LtVision]::SetProcessDPIAware() | Out-Null

# 兼容新旧安装包：ProcName 可以是逗号分隔的多个候选进程名（如 WorkBuddy,WorkBuddy-app）。
$procNames = @($ProcName -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$procs = @()
foreach ($pn in $procNames) {
  $procs += @(Get-Process -Name $pn -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
}
if ($procs.Count -eq 0) { Write-Output "RESULT=NO_WINDOW"; exit 1 }
$proc = $procs[0]
if (-not [string]::IsNullOrWhiteSpace($TitleHint)) {
  $match = $procs |
    Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.IndexOf($TitleHint, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
    Select-Object -First 1
  if ($match) { $proc = $match }
}
$hwnd = $proc.MainWindowHandle

function Focus-Target {
  for ($try = 0; $try -lt 3; $try++) {
    [LtVision]::ShowWindow($hwnd, 9) | Out-Null
    try {
      $shell = New-Object -ComObject WScript.Shell
      [void]$shell.AppActivate($proc.Id)
    } catch { }
    Start-Sleep -Milliseconds 300
    if ([LtVision]::GetForegroundWindow() -eq $hwnd) { return $true }
    [LtVision]::SetForegroundWindow($hwnd) | Out-Null
    Start-Sleep -Milliseconds 250
    if ([LtVision]::GetForegroundWindow() -eq $hwnd) { return $true }
    # 前台锁阻止 SetForegroundWindow 时，附到当前前台线程再试一次。
    try {
      $fg = [LtVision]::GetForegroundWindow()
      [uint32]$fgPid = 0
      $fgThread = [LtVision]::GetWindowThreadProcessId($fg, [ref]$fgPid)
      $cur = [LtVision]::GetCurrentThreadId()
      [LtVision]::AttachThreadInput($cur, $fgThread, $true) | Out-Null
      [LtVision]::SetForegroundWindow($hwnd) | Out-Null
      [LtVision]::AttachThreadInput($cur, $fgThread, $false) | Out-Null
      Start-Sleep -Milliseconds 250
    } catch { }
    if ([LtVision]::GetForegroundWindow() -eq $hwnd) { return $true }
    Start-Sleep -Milliseconds 250
  }
  return $false
}

$foreground = Focus-Target

$r = New-Object LtVision+RECT
$w = 0
$h = 0
for ($i = 0; $i -lt 8; $i++) {
  if ([LtVision]::GetWindowRect($hwnd, [ref]$r)) {
    $w = $r.Right - $r.Left
    $h = $r.Bottom - $r.Top
    if ($w -ge 100 -and $h -ge 100) { break }
  }
  Start-Sleep -Milliseconds 200
}
if ($w -lt 100 -or $h -lt 100) { Write-Output "RESULT=BAD_RECT"; exit 2 }

$inv = [Globalization.CultureInfo]::InvariantCulture
$nx = [double]::Parse($X, $inv)
$ny = [double]::Parse($Y, $inv)
$px = [int]($r.Left + $nx * $w)
$py = [int]($r.Top + $ny * $h)

function Click-At([int]$x, [int]$y) {
  [LtVision]::SetCursorPos($x, $y) | Out-Null
  Start-Sleep -Milliseconds 140
  [LtVision]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 60
  [LtVision]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
}

if ($Action -eq "fill" -or $Action -eq "fill_tab") {
  if (-not $foreground) { Write-Output "RESULT=NOT_FOREGROUND"; exit 6 }
  if (-not (Test-Path -LiteralPath $TextFile)) { Write-Output "RESULT=NO_TEXT"; exit 3 }
  $text = Get-Content -LiteralPath $TextFile -Raw -Encoding UTF8
  if ([string]::IsNullOrWhiteSpace($text)) { Write-Output "RESULT=NO_TEXT"; exit 3 }
  # 点击激活窗口与点击聚焦输入框可能是两次点击：先点一次确保窗口激活，
  # 稍等片刻再点一次输入框，避免第一次点击被 Electron 窗口吞掉导致粘贴落空。
  Click-At $px $py
  Start-Sleep -Milliseconds 250
  Click-At $px $py
  Start-Sleep -Milliseconds 450
  if ($Action -eq "fill_tab") {
    # 有些输入框点击后光标不一定在正文区：用 Tab 把焦点推进输入框再粘贴。
    try {
      [System.Windows.Forms.SendKeys]::SendWait("{TAB}")
      Start-Sleep -Milliseconds 300
    } catch { }
  }
  try {
    Set-Clipboard -Value $text
    Start-Sleep -Milliseconds 220
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } catch {
    Write-Output ("RESULT=PASTE_FAIL " + $_.Exception.Message)
    exit 4
  }
  Start-Sleep -Milliseconds 900
} elseif ($Action -eq "submit") {
  if (-not $foreground) { Write-Output "RESULT=NOT_FOREGROUND"; exit 6 }
  Click-At $px $py
  Start-Sleep -Milliseconds 1200
} elseif ($Action -eq "enter") {
  if (-not $foreground) { Write-Output "RESULT=NOT_FOREGROUND"; exit 6 }
  Click-At $px $py
  Start-Sleep -Milliseconds 350
  try {
    [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
  } catch {
    Write-Output ("RESULT=SEND_FAIL " + $_.Exception.Message)
    exit 6
  }
  Start-Sleep -Milliseconds 1200
}

function Save-Shot([string]$path) {
  $bmp = New-Object System.Drawing.Bitmap($w, $h)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $hdc = $g.GetHdc()
  $ok = [LtVision]::PrintWindow($hwnd, $hdc, 2)
  $g.ReleaseHdc($hdc)
  $g.Dispose()
  # PrintWindow 对部分硬件加速/Electron 窗口会返回黑图但依然返回 true；
  # 采样几个点判断是否空白，空白或失败时在窗口处于前台的情况下改用屏幕抓取兜底。
  $blank = $true
  try {
    $lit = 0
    for ($i = 1; $i -le 5; $i++) {
      for ($j = 1; $j -le 5; $j++) {
        $sx = [Math]::Min($w - 1, [int]($w * $i / 6))
        $sy = [Math]::Min($h - 1, [int]($h * $j / 6))
        $c = $bmp.GetPixel($sx, $sy)
        if (($c.R + $c.G + $c.B) -gt 30) { $lit++ }
      }
    }
    if ($lit -ge 2) { $blank = $false }
  } catch { }
  if ((-not $ok) -or $blank) {
    if ([LtVision]::GetForegroundWindow() -eq $hwnd) {
      try {
        $g2 = [System.Drawing.Graphics]::FromImage($bmp)
        $g2.CopyFromScreen($r.Left, $r.Top, 0, 0, (New-Object System.Drawing.Size($w, $h)))
        $g2.Dispose()
        $ok = $true
        $blank = $false
      } catch { }
    }
  }
  if ($blank) {
    try { $bmp.Dispose() } catch { }
    return $false
  }
  try {
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    return $true
  } catch {
    try { $bmp.Dispose() } catch { }
    return $false
  }
}

if (-not (Save-Shot $OutFile)) { Write-Output "RESULT=CAPTURE_FAIL"; exit 5 }
Write-Output ("RESULT=OK RECT=" + $r.Left + "," + $r.Top + "," + $w + "x" + $h)
