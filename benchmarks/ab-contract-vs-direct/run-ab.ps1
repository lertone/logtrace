# Log Trace A/B: contract mode vs direct agent (3 runs, medians).
# Reproduces the numbers in REPORT.md. Requires opencode + opencode/big-pickle.
param(
  [string]$Model = "opencode/big-pickle",
  [int]$TimeoutSec = 300,
  [int]$Runs = 3
)

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Logs = Join-Path $Root "logs"
New-Item -ItemType Directory -Force $Logs | Out-Null

$Base = Join-Path $env:TEMP "logtrace-ab"
$Direct = Join-Path $Base "direct"
$Contract = Join-Path $Base "contract"

$Task = "在当前目录创建 answer.txt，内容为 42。完成后只输出 DONE。"

function Reset-Dir([string]$Path) {
  New-Item -ItemType Directory -Force $Path | Out-Null
  Get-ChildItem $Path -Force | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

# The contract arm must use a copy so the benchmark never writes the real ledger.
function Write-ContractCopy([string]$Dir) {
  $realContract = Join-Path $Root "..\..\AGENTS.md"
  $text = Get-Content -Raw -Encoding utf8 $realContract
  $text = $text.Replace('`Log Trace`', '`AB-Benchmark`')
  $text = $text.Replace('inbox/Log_Trace.md', 'inbox/AB-Benchmark.md')
  $text = $text.Replace('inbox/Log_Trace.todos.md', 'inbox/AB-Benchmark.todos.md')
  $text = $text.Replace('project":"Log Trace"', 'project":"AB-Benchmark"')
  $text = $text.Replace('`~/.agent-ledger/ledger.jsonl`', '`./.ab-ledger.jsonl`')
  Set-Content -Encoding utf8 (Join-Path $Dir "AGENTS.md") $text
}

# Global Log Trace pointer files that would contaminate the direct arm.
$Globals = @(
  "$env:USERPROFILE\.config\opencode\AGENTS.md",
  "$env:USERPROFILE\.claude\CLAUDE.md",
  "$env:USERPROFILE\.codex\AGENTS.md"
)

function Move-Globals([bool]$away) {
  foreach ($file in $Globals) {
    $bak = "$file.ab-bak"
    if ($away) {
      if (Test-Path $file) { Move-Item $file $bak -Force }
    } else {
      if (Test-Path $bak) { Move-Item $bak $file -Force }
    }
  }
}

function Invoke-Arm([string]$Name, [string]$Dir) {
  Reset-Dir $Dir
  if ($Name -like "contract-*") { Write-ContractCopy $Dir }
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Push-Location $Dir
  try {
    $output = & opencode run --auto -m $Model $Task 2>&1
    $exit = $LASTEXITCODE
  } finally {
    Pop-Location
  }
  $sw.Stop()
  $output | Set-Content -Encoding utf8 (Join-Path $Logs "$Name.txt")
  $meta = [ordered]@{
    arm = $Name
    model = $Model
    task = $Task
    dir = $Dir
    exit_code = $exit
    elapsed_ms = $sw.ElapsedMilliseconds
    answer = if (Test-Path (Join-Path $Dir "answer.txt")) {
      (Get-Content -Raw (Join-Path $Dir "answer.txt")).Trim()
    } else { "" }
    ledger_lines = if (Test-Path (Join-Path $Dir ".ab-ledger.jsonl")) {
      (Get-Content (Join-Path $Dir ".ab-ledger.jsonl")).Count
    } else { 0 }
  }
  $meta | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $Logs "$Name-meta.json")
  return $meta
}

function Get-Session([string]$Name, [string]$Dir) {
  $dirKey = $Dir.Replace('\', '/')
  $query = "SELECT id, model, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, cost, time_created, time_updated, (time_updated-time_created) AS ms, title FROM session WHERE directory='$dirKey' ORDER BY time_created DESC LIMIT 1"
  $json = & opencode db $query --format json 2>&1
  $json | Set-Content -Encoding utf8 (Join-Path $Logs "$Name-session.json")
  return ($json | ConvertFrom-Json | Select-Object -First 1)
}

function Get-Median($Values) {
  $sorted = @($Values | ForEach-Object { [double]$_ } | Sort-Object)
  $n = $sorted.Count
  if ($n -eq 0) { return 0 }
  if ($n % 2 -eq 1) { return $sorted[[int](($n - 1) / 2)] }
  return ($sorted[$n / 2 - 1] + $sorted[$n / 2]) / 2
}

function Summarize([object[]]$Runs) {
  $wall = @($Runs | ForEach-Object { $_.meta.elapsed_ms })
  $input = @($Runs | ForEach-Object { $_.session.tokens_input })
  $output = @($Runs | ForEach-Object { $_.session.tokens_output })
  $reasoning = @($Runs | ForEach-Object { $_.session.tokens_reasoning })
  $cache = @($Runs | ForEach-Object { $_.session.tokens_cache_read })
  $visible = @($Runs | ForEach-Object {
    [double]$_.session.tokens_input + [double]$_.session.tokens_output + [double]$_.session.tokens_reasoning
  })
  return [ordered]@{
    wall_ms = Get-Median $wall
    input = Get-Median $input
    output = Get-Median $output
    reasoning = Get-Median $reasoning
    cache_read = Get-Median $cache
    visible = Get-Median $visible
    correct = (@($Runs | Where-Object { $_.meta.answer -eq "42" }).Count -eq $Runs.Count)
  }
}

# Both arms run without global Log Trace pointers. OpenCode has no persona or
# skill assigned, so the new Log Trace deliberately writes no pointer for it;
# moving them also stops a long-running desktop process from reintroducing one
# in the middle of a run.
Move-Globals $true
$directRuns = @()
$contractRuns = @()
try {
  for ($i = 1; $i -le $Runs; $i++) {
    $meta = Invoke-Arm "direct-$i" $Direct
    $session = Get-Session "direct-$i" $Direct
    $directRuns += [pscustomobject]@{ meta = $meta; session = $session }
  }
  for ($i = 1; $i -le $Runs; $i++) {
    $meta = Invoke-Arm "contract-$i" $Contract
    $session = Get-Session "contract-$i" $Contract
    $contractRuns += [pscustomobject]@{ meta = $meta; session = $session }
  }
} finally {
  Move-Globals $false
}

$directSummary = Summarize $directRuns
$contractSummary = Summarize $contractRuns
$tokenOverhead = if ($directSummary.visible -gt 0) {
  (($contractSummary.visible - $directSummary.visible) / $directSummary.visible) * 100
} else { 0 }
$wallOverhead = if ($directSummary.wall_ms -gt 0) {
  (($contractSummary.wall_ms - $directSummary.wall_ms) / $directSummary.wall_ms) * 100
} else { 0 }
$contractCorrect = $contractSummary.correct -and (@($contractRuns | Where-Object { $_.meta.ledger_lines -ge 1 }).Count -eq $contractRuns.Count)
$passed = $directSummary.correct -and $contractCorrect -and $tokenOverhead -le 25 -and $wallOverhead -le 30

$result = [ordered]@{
  generated_at = (Get-Date).ToString("o")
  model = $Model
  task = $Task
  runs = $Runs
  direct = [ordered]@{ runs = $directRuns; median = $directSummary }
  contract = [ordered]@{ runs = $contractRuns; median = $contractSummary }
  overhead = [ordered]@{
    visible_token_pct = [math]::Round($tokenOverhead, 1)
    wall_pct = [math]::Round($wallOverhead, 1)
  }
  passed = $passed
}
$result | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 (Join-Path $Logs "results.json")

"Direct:   wall={0}ms visible={1} input={2} cache_read={3} correct={4}" -f `
  $directSummary.wall_ms, $directSummary.visible, $directSummary.input, `
  $directSummary.cache_read, $directSummary.correct
"Contract: wall={0}ms visible={1} input={2} cache_read={3} correct={4} ledger={5}" -f `
  $contractSummary.wall_ms, $contractSummary.visible, $contractSummary.input, `
  $contractSummary.cache_read, $contractCorrect, (($contractRuns | ForEach-Object { $_.meta.ledger_lines }) -join ",")
"Overhead: token={0}% wall={1}% passed={2}" -f `
  [math]::Round($tokenOverhead, 1), [math]::Round($wallOverhead, 1), $passed
