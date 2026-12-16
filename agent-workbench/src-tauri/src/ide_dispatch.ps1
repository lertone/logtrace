param(
  [Parameter(Mandatory = $true)][string]$ProcName,
  [Parameter(Mandatory = $true)][string]$TextFile,
  [string]$TitleHint = "",
  [int]$TimeoutMs = 6000,
  [switch]$NoSend
)

# Log Trace: hand a task straight to an IDE / desktop assistant.
# Strategy: focus the app, locate its chat editor through UI Automation,
# paste the task text with a real keystroke (React editors ignore ValuePattern)
# and press Enter. Progress is reported stage by stage so the caller can show
# "已定位窗口 → 已写入 → 已发送 → 已确认接收" instead of a single guess.
# If no editor is exposed, report NO_EDIT so the caller can fall back to
# "open project + copy to clipboard" instead of pasting into the code editor.

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type @"
using System;
using System.Runtime.InteropServices;
public class LtIde {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@

function Write-Result([string]$value) { Write-Output ("RESULT=" + $value) }
function Write-Stage([string]$value) { Write-Output ("STAGE=" + $value) }

if (-not (Test-Path -LiteralPath $TextFile)) { Write-Result "NO_TEXT"; exit 2 }
$text = Get-Content -LiteralPath $TextFile -Raw -Encoding UTF8
if ([string]::IsNullOrWhiteSpace($text)) { Write-Result "NO_TEXT"; exit 2 }

# Prefer a process that owns a visible main window; Electron apps spawn many
# helper processes with no window at all. When the caller knows the project
# name, prefer the window whose title mentions it so a second IDE window does
# not receive another project's task.
$candidates = @(Get-Process -Name $ProcName -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
if ($candidates.Count -eq 0) { Write-Result "NO_WINDOW"; exit 1 }
$proc = $candidates[0]
if (-not [string]::IsNullOrWhiteSpace($TitleHint)) {
  $match = $candidates |
    Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.IndexOf($TitleHint, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
    Select-Object -First 1
  if ($match) { $proc = $match }
}

$hwnd = $proc.MainWindowHandle
[LtIde]::ShowWindow($hwnd, 9) | Out-Null
$activated = $false
try {
  $shell = New-Object -ComObject WScript.Shell
  $activated = $shell.AppActivate($proc.Id)
} catch { }
if (-not $activated) { [LtIde]::SetForegroundWindow($hwnd) | Out-Null }
Start-Sleep -Milliseconds 700
Write-Stage "WINDOW"

$root = [System.Windows.Automation.AutomationElement]::RootElement
$pidCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $proc.Id)
# 只认 Edit 控件：Document 往往是整个代码编辑器，盲贴会污染源码文件。
$editCond = New-Object System.Windows.Automation.PropertyCondition(
  [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
  [System.Windows.Automation.ControlType]::Edit)

# The first UIA query only switches Chromium accessibility on; the tree shows
# up on a later attempt, so poll instead of failing once.
$target = $null
$deadline = [DateTime]::Now.AddMilliseconds($TimeoutMs)
while ([DateTime]::Now -lt $deadline -and -not $target) {
  $win = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $pidCond)
  if ($win) {
    $edits = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $editCond)
    # 多个输入框时挑最像聊天框的：名字命中聊天关键词，否则取靠下且较宽的。
    $best = $null
    $bestScore = -1
    foreach ($e in $edits) {
      if ($e.Current.IsOffscreen) { continue }
      if (-not $e.Current.IsEnabled) { continue }
      $rect = $e.Current.BoundingRectangle
      if ($rect.Width -lt 120) { continue }
      $name = [string]$e.Current.Name
      $score = $rect.Top / 10 + $rect.Width / 100
      if ($name -match '(?i)chat|ask|message|task|聊天|任务|提问|输入') { $score += 10000 }
      if ($score -gt $bestScore) { $bestScore = $score; $best = $e }
    }
    $target = $best
  }
  if (-not $target) { Start-Sleep -Milliseconds 500 }
}
if (-not $target) { Write-Result "NO_EDIT"; exit 3 }
Write-Stage "LOCATED"

try { $target.SetFocus() } catch { }
Start-Sleep -Milliseconds 300

Set-Clipboard -Value $text
Start-Sleep -Milliseconds 200
try {
  [System.Windows.Forms.SendKeys]::SendWait("^v")
} catch {
  Write-Result "PASTE_FAIL"
  exit 4
}
Start-Sleep -Milliseconds 600

# Confirm the text really landed in the editor before pressing Enter, so a
# failed paste never submits an empty prompt.
$landed = $false
try {
  $value = $target.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
  if ($value -and $value.Length -gt 0) { $landed = $true }
} catch {
  $landed = $true
}
if (-not $landed) { Write-Result "PASTE_EMPTY"; exit 5 }
Write-Stage "WRITTEN"

if ($NoSend) { Write-Result "UIA_FILLED"; exit 0 }

try {
  [System.Windows.Forms.SendKeys]::SendWait("{ENTER}")
} catch {
  Write-Result "SEND_FAIL"
  exit 6
}
Write-Stage "SENT"

# 回车后输入框被清空，说明这条消息已经被提交，作为「已确认接收」的唯一
# 本机证据；读不到值就当作未确认，绝不显示成派单成功。
Start-Sleep -Milliseconds 500
$cleared = $false
try {
  $after = $target.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value
  $cleared = -not $after -or $after.Trim().Length -eq 0
} catch { }
if ($cleared) { Write-Result "UIA_CONFIRMED"; exit 0 }
Write-Result "UIA_SENT"
