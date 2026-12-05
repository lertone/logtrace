# Build transcript proof images for the A/B report.
# The agent shell runs on a non-interactive desktop, so live terminal windows
# cannot be captured. Instead the exact captured logs are rendered as a
# terminal-style HTML page and screenshotted with headless Edge.
$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Logs = Join-Path $Root "logs"
$Shots = Join-Path $Root "screenshots"
New-Item -ItemType Directory -Force $Shots | Out-Null

function Read-Json($path) {
  Get-Content -Raw -Encoding utf8 $path | ConvertFrom-Json
}

$result = Read-Json (Join-Path $Logs "results.json")
$direct = $result.direct.median
$contract = $result.contract.median
# Use the run whose wall time is the arm median for the transcript screenshot.
$directRun = $result.direct.runs | Sort-Object { [math]::Abs($_.meta.elapsed_ms - $direct.wall_ms) } | Select-Object -First 1
$contractRun = $result.contract.runs | Sort-Object { [math]::Abs($_.meta.elapsed_ms - $contract.wall_ms) } | Select-Object -First 1

$directProof = @"
=== Log Trace A/B · 直接 Agent（3 次中位数）===
Model : $($result.model)
Task  : $($result.task)
Runs  : $($result.runs)
Wall  : $($direct.wall_ms) ms  (中位数)
Tokens: input $($direct.input) | output $($direct.output) | reasoning $($direct.reasoning)
Visible total: $($direct.visible)
Cache : read $($direct.cache_read)
Artifact: answer.txt = $($directRun.meta.answer) | ledger lines = $($directRun.meta.ledger_lines)
Session: $($directRun.session.id)

--- opencode output（对应中位数墙钟的那一次）---
$(((Get-Content -Raw -Encoding utf8 (Join-Path $Logs "$($directRun.meta.arm).txt")) -replace '\[[0-9;]*m','').Trim())
"@

$contractProof = @"
=== Log Trace A/B · 契约模式（3 次中位数）===
Model : $($result.model)
Task  : $($result.task)
Runs  : $($result.runs)
Contract: AGENTS.md v5 present
Wall  : $($contract.wall_ms) ms  (中位数)
Tokens: input $($contract.input) | output $($contract.output) | reasoning $($contract.reasoning)
Visible total: $($contract.visible)
Cache : read $($contract.cache_read)
Artifact: answer.txt = $($contractRun.meta.answer) | ledger lines = $($contractRun.meta.ledger_lines)
Session: $($contractRun.session.id)

--- opencode output（对应中位数墙钟的那一次）---
$(((Get-Content -Raw -Encoding utf8 (Join-Path $Logs "$($contractRun.meta.arm).txt")) -replace '\[[0-9;]*m','').Trim())
"@

$runRows = @()
foreach ($run in $result.direct.runs) {
  $runRows += "direct   $($run.meta.arm.PadRight(10)) wall $($run.meta.elapsed_ms)ms  visible $([double]$run.session.tokens_input + [double]$run.session.tokens_output + [double]$run.session.tokens_reasoning)"
}
foreach ($run in $result.contract.runs) {
  $runRows += "contract $($run.meta.arm.PadRight(10)) wall $($run.meta.elapsed_ms)ms  visible $([double]$run.session.tokens_input + [double]$run.session.tokens_output + [double]$run.session.tokens_reasoning)  ledger $($run.meta.ledger_lines)"
}

$summaryProof = @"
=== Log Trace A/B · 汇总（3 次中位数）===
Model: $($result.model)
Task : 创建 answer.txt=42，输出 DONE
Date : $($result.generated_at)

指标                  直接          契约          变化
Wall (ms)             $($direct.wall_ms)        $($contract.wall_ms)        +$($result.overhead.wall_pct)%
Input tokens          $($direct.input)       $($contract.input)       +$([math]::Round($contract.input - $direct.input, 0))
Output tokens         $($direct.output)           $($contract.output)           +$([math]::Round($contract.output - $direct.output, 0))
Reasoning tokens      $($direct.reasoning)            $($contract.reasoning)            +$([math]::Round($contract.reasoning - $direct.reasoning, 0))
Cache read            $($direct.cache_read)       $($contract.cache_read)       +$([math]::Round($contract.cache_read - $direct.cache_read, 0))
Visible total         $($direct.visible)      $($contract.visible)      +$($result.overhead.visible_token_pct)%

判定: 通过线（可见 Token ≤25%，墙钟 ≤30%）
      Token $($result.overhead.visible_token_pct)% · Wall $($result.overhead.wall_pct)% · passed=$($result.passed)

--- 每次运行 ---
$($runRows -join "`n")

结论: 固定开销已从 +101% Token / +173% 墙钟降到 +$($result.overhead.visible_token_pct)% / +$($result.overhead.wall_pct)%；
      待办只写结果文件，由 Log Trace 合并；普通任务只追加一次账本。
"@

$proofs = @(
  @{ Name = "direct"; Title = "Log Trace A/B · Direct"; Text = $directProof; Height = 900 },
  @{ Name = "contract"; Title = "Log Trace A/B · Contract"; Text = $contractProof; Height = 900 },
  @{ Name = "summary"; Title = "Log Trace A/B · Summary"; Text = $summaryProof; Height = 1100 }
)

$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
$profile = Join-Path $env:TEMP "logtrace-ab-edge"

foreach ($proof in $proofs) {
  $encoded = [System.Net.WebUtility]::HtmlEncode($proof.Text)
  $html = @"
<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<style>
  :root { color-scheme: dark; }
  body { margin:0; background:#0b0e14; color:#d7dde8;
    font:13px/1.6 "Cascadia Code", Consolas, "Microsoft YaHei", monospace; }
  .wrap { max-width:1520px; margin:0 auto; padding:26px 30px; }
  .bar { display:flex; align-items:center; gap:10px; padding-bottom:10px;
    margin-bottom:16px; border-bottom:1px solid #232a36; color:#8b96a8; font-size:12.5px; }
  .dot { width:9px; height:9px; border-radius:50%; background:#4fd1a5; }
  pre { margin:0; white-space:pre-wrap; word-break:break-word; }
  .foot { margin-top:18px; padding-top:10px; border-top:1px solid #232a36;
    color:#6f7a8d; font-size:12px; }
</style></head>
<body><div class="wrap">
  <div class="bar"><span class="dot"></span><span>Log Trace A/B · transcript</span>
    <span style="margin-left:auto">$($proof.Title)</span></div>
  <pre>$encoded</pre>
  <div class="foot">Source: benchmarks/ab-contract-vs-direct/logs · rendered from captured stdout and OpenCode session DB</div>
</div></body></html>
"@
  $htmlPath = Join-Path $Logs "proof-$($proof.Name).html"
  $html | Set-Content -Encoding utf8 $htmlPath
  $pngPath = Join-Path $Shots "$($proof.Name).png"
  & $edge --headless=new --disable-gpu --hide-scrollbars --no-first-run `
    --user-data-dir="$profile" --window-size=1600,$($proof.Height) `
    --screenshot="$pngPath" "file:///$($htmlPath.Replace('\','/'))" 2>$null | Out-Null
}

Get-ChildItem $Shots | Select-Object Name, Length
