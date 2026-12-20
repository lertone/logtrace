param(
  [Parameter(Mandatory = $true)][ValidateSet("capture", "fill", "submit")][string]$Action,
  [Parameter(Mandatory = $true)][string]$ProcName,
  [Parameter(Mandatory = $true)][string]$OutFile,
  [string]$TitleHint = "",
  [string]$TextFile = "",
  [string]$X = "0",
  [string]$Y = "0"
)

# Log Trace: 视觉派单辅助脚本。
# 不依赖 UI Automation：capture 把目标窗口画面截给视觉模型定位输入框；
# fill 按归一化坐标点击输入框、粘贴任务文字并截图；submit 点击发送按钮并截图复核。
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LtVision {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@
[LtVision]::SetProcessDPIAware() | Out-Null

$procs = @(Get-Process -Name $ProcName -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
if ($procs.Count -eq 0) { Write-Output "RESULT=NO_WINDOW"; exit 1 }
$proc = $procs[0]
if (-not [string]::IsNullOrWhiteSpace($TitleHint)) {
  $match = $procs |
    Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.IndexOf($TitleHint, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
    Select-Object -First 1
  if ($match) { $proc = $match }
}
$hwnd = $proc.MainWindowHandle
[LtVision]::ShowWindow($hwnd, 9) | Out-Null
[LtVision]::SetForegroundWindow($hwnd) | Out-Null
Start-Sleep -Milliseconds 500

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

if ($Action -eq "fill") {
  if (-not (Test-Path -LiteralPath $TextFile)) { Write-Output "RESULT=NO_TEXT"; exit 3 }
  $text = Get-Content -LiteralPath $TextFile -Raw -Encoding UTF8
  if ([string]::IsNullOrWhiteSpace($text)) { Write-Output "RESULT=NO_TEXT"; exit 3 }
  $sx = [int]($r.Left + $nx * $w)
  $sy = [int]($r.Top + $ny * $h)
  [LtVision]::SetCursorPos($sx, $sy) | Out-Null
  Start-Sleep -Milliseconds 140
  [LtVision]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 60
  [LtVision]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 380
  try {
    Set-Clipboard -Value $text
    Start-Sleep -Milliseconds 160
    [System.Windows.Forms.SendKeys]::SendWait("^v")
  } catch {
    Write-Output ("RESULT=PASTE_FAIL " + $_.Exception.Message)
    exit 4
  }
  Start-Sleep -Milliseconds 750
} elseif ($Action -eq "submit") {
  [LtVision]::SetForegroundWindow($hwnd) | Out-Null
  Start-Sleep -Milliseconds 250
  $sx = [int]($r.Left + $nx * $w)
  $sy = [int]($r.Top + $ny * $h)
  [LtVision]::SetCursorPos($sx, $sy) | Out-Null
  Start-Sleep -Milliseconds 140
  [LtVision]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 60
  [LtVision]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 1000
}

$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
$ok = [LtVision]::PrintWindow($hwnd, $hdc, 2)
$g.ReleaseHdc($hdc)
$g.Dispose()
try {
  $bmp.Save($OutFile, [System.Drawing.Imaging.ImageFormat]::Png)
} catch {
  $bmp.Dispose()
  Write-Output ("RESULT=SAVE_FAIL " + $_.Exception.Message)
  exit 5
}
$bmp.Dispose()
if (-not $ok) { Write-Output "RESULT=PRINT_FAIL"; exit 5 }
Write-Output ("RESULT=OK RECT=" + $r.Left + "," + $r.Top + "," + $w + "x" + $h)
