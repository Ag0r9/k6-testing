<#
.SYNOPSIS
  Runs the gRPC-stream (grpcio) and REST-stream (FastAPI/asyncio) k6
  benchmarks across a matrix of RESPONSE_BYTES x VUS ("concurrency")
  combinations using Docker Desktop, then produces a CSV + JSON with the
  achieved RPS (k6 `iterations.rate`) and a self-contained HTML report with
  one grouped bar chart per VUS level (RESPONSE_BYTES on the x-axis,
  grpcio vs FastAPI as series) - similar to a "RPS (grpcio vs FastAPI)" chart.

.DESCRIPTION
  One-command entry point (only requires Docker Desktop, no local Node/k6
  install needed):

    powershell -File scripts/rps-matrix.ps1

  Override any of the parameters, e.g.:

    powershell -File scripts/rps-matrix.ps1 -ResponseBytesList "8,512" -VusList "10,100" -Duration 10s

  Note: VUS=10000 spins up 10000 concurrent streams/requests per run. Make
  sure Docker Desktop has enough CPU/memory allocated (Settings > Resources)
  before running the full default matrix; try a smaller matrix first.
#>

param(
  [string]$ResponseBytesList = "8,512,16384,65536,262144",
  [string]$VusList = "10,100,1000,10000",
  [string]$Duration = "15s",
  [int]$StreamCount = 10,
  [int]$ServerDelayMs = 0,
  [switch]$KeepServer
)

$ErrorActionPreference = "Stop"

$ROOT = Split-Path -Parent $PSScriptRoot
$ReportDir = Join-Path $ROOT "reports/matrix"
$TS = (Get-Date).ToString("yyyy-MM-ddTHH-mm-ss")
$Culture = [System.Globalization.CultureInfo]::InvariantCulture

New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null

$BytesValues = $ResponseBytesList -split ',' | ForEach-Object { [int]$_.Trim() }
$VusValues = $VusList -split ',' | ForEach-Object { [int]$_.Trim() }

$tools = @(
  [PSCustomObject]@{
    Key = 'grpc'; Label = 'grpcio (gRPC stream)'; ChartLabel = 'grpcio'
    Service = 'grpc-stream'; Script = 'k6/grpc-stream-benchmark.js'
    LatencyMetric = 'grpc_stream_total_duration'; ErrorMetric = $null; Color = '#4285F4'
  },
  [PSCustomObject]@{
    Key = 'rest'; Label = 'FastAPI (REST stream)'; ChartLabel = 'FastAPI'
    Service = 'rest-stream'; Script = 'k6/rest-stream-benchmark.js'
    LatencyMetric = 'rest_stream_total_duration'; ErrorMetric = 'http_req_failed'; Color = '#EA4335'
  }
)

function Fmt($value) {
  if ($null -eq $value) { return "" }
  return $value.ToString($Culture)
}

function Stop-Server {
  if ($KeepServer) {
    Write-Host "`nKeepServer set, leaving the server container running."
    return
  }
  Write-Host "`n=== Stopping server container ==="
  docker compose down
}

Write-Host "=== Ensuring benchmark server is built and running (docker compose) ==="
docker compose up -d --build server
if ($LASTEXITCODE -ne 0) {
  throw "Failed to start server container"
}

$combos = New-Object System.Collections.Generic.List[object]
foreach ($tool in $tools) {
  foreach ($vus in $VusValues) {
    foreach ($bytes in $BytesValues) {
      $combos.Add([PSCustomObject]@{ Tool = $tool; Vus = $vus; Bytes = $bytes })
    }
  }
}

$total = $combos.Count
Write-Host "`nRunning $total k6 stream benchmarks (this can take a while)..."

$rows = New-Object System.Collections.Generic.List[object]
$i = 0

try {
  foreach ($combo in $combos) {
    $i++
    $tool = $combo.Tool
    $vus = $combo.Vus
    $bytes = $combo.Bytes

    $fileName = "matrix-$($tool.Key)-vus$vus-bytes$bytes.json"
    $hostPath = Join-Path $ReportDir $fileName
    $containerPath = "/scripts/reports/matrix/$fileName"

    if (Test-Path $hostPath) { Remove-Item $hostPath -Force }

    Write-Host "`n[$i/$total] $($tool.Label) | VUS=$vus | RESPONSE_BYTES=$bytes"

    docker compose run --rm `
      -e "VUS=$vus" `
      -e "RESPONSE_BYTES=$bytes" `
      -e "SERVER_DELAY_MS=$ServerDelayMs" `
      -e "STREAM_COUNT=$StreamCount" `
      -e "DURATION=$Duration" `
      $tool.Service `
      run --summary-export $containerPath $tool.Script
    $exitCode = $LASTEXITCODE

    if (-not (Test-Path $hostPath)) {
      Write-Warning "  -> no summary produced (exit code $exitCode), recording as failed run"
      $rows.Add([PSCustomObject]@{ Tool = $tool.Key; Vus = $vus; Bytes = $bytes; Rps = $null; LatencyP95 = $null; ErrorRate = $null; Ok = $false })
      continue
    }

    $summary = Get-Content $hostPath -Raw | ConvertFrom-Json
    $rps = $summary.metrics.iterations.rate
    $latencyP95 = $summary.metrics.($tool.LatencyMetric).'p(95)'

    if ($tool.ErrorMetric) {
      $errorRate = $summary.metrics.($tool.ErrorMetric).value
    } else {
      $checksValue = $summary.metrics.checks.value
      if ($null -eq $checksValue) { $checksValue = 1 }
      $errorRate = 1 - $checksValue
    }

    $rows.Add([PSCustomObject]@{
      Tool = $tool.Key; Vus = $vus; Bytes = $bytes
      Rps = $rps; LatencyP95 = $latencyP95; ErrorRate = $errorRate; Ok = ($exitCode -eq 0)
    })
  }

  # --- CSV ---
  $csvPath = Join-Path $ReportDir "matrix-results-$TS.csv"
  $jsonPath = Join-Path $ReportDir "matrix-results-$TS.json"
  $htmlPath = Join-Path $ReportDir "matrix-report-$TS.html"

  $csvLines = New-Object System.Collections.Generic.List[string]
  $csvLines.Add("tool,vus,response_bytes,rps,latency_p95_ms,error_rate,ok")
  foreach ($r in $rows) {
    $csvLines.Add("$($r.Tool),$($r.Vus),$($r.Bytes),$(Fmt $r.Rps),$(Fmt $r.LatencyP95),$(Fmt $r.ErrorRate),$($r.Ok)")
  }
  Set-Content -Path $csvPath -Value ($csvLines -join "`n") -Encoding utf8

  $rows | ConvertTo-Json -Depth 5 | Set-Content -Path $jsonPath -Encoding utf8

  # --- HTML report (Chart.js via CDN) ---
  function Get-SeriesForVus([int]$vus, [string]$toolKey) {
    $series = New-Object System.Collections.Generic.List[string]
    foreach ($bytes in $BytesValues) {
      $row = $rows | Where-Object { $_.Vus -eq $vus -and $_.Bytes -eq $bytes -and $_.Tool -eq $toolKey } | Select-Object -First 1
      if ($row -and $null -ne $row.Rps) {
        $series.Add((Fmt ([math]::Round([double]$row.Rps, 2))))
      } else {
        $series.Add("null")
      }
    }
    return "[" + ($series -join ",") + "]"
  }

  $labelsJson = "[" + (($BytesValues | ForEach-Object { '"' + "$_ b" + '"' }) -join ",") + "]"

  $chartBlocks = New-Object System.Collections.Generic.List[string]
  $chartScripts = New-Object System.Collections.Generic.List[string]

  for ($vi = 0; $vi -lt $VusValues.Count; $vi++) {
    $vus = $VusValues[$vi]
    $chartBlocks.Add("<div class=""chart-block""><canvas id=""chart-$vi"" height=""110""></canvas></div>")

    $grpcData = Get-SeriesForVus -vus $vus -toolKey 'grpc'
    $restData = Get-SeriesForVus -vus $vus -toolKey 'rest'

    $chartScripts.Add(@"
    new Chart(document.getElementById('chart-$vi'), {
      type: 'bar',
      data: {
        labels: $labelsJson,
        datasets: [
          { label: 'grpcio', backgroundColor: '#4285F4', data: $grpcData },
          { label: 'FastAPI', backgroundColor: '#EA4335', data: $restData },
        ],
      },
      options: {
        responsive: true,
        plugins: { title: { display: true, text: 'RPS (grpcio vs FastAPI) @ VUS=$vus' } },
        scales: {
          y: { beginAtZero: true, title: { display: true, text: 'RPS' } },
          x: { title: { display: true, text: 'bytes' } },
        },
      },
    });
"@)
  }

  $html = @"
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>gRPC vs REST streaming RPS matrix</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4"></script>
  <style>
    body { font-family: sans-serif; margin: 2rem; }
    .chart-block { max-width: 800px; margin-bottom: 3rem; }
    h1 { margin-bottom: 0.2rem; }
    p.meta { color: #555; margin-top: 0; }
  </style>
</head>
<body>
  <h1>gRPC (grpcio) vs REST (FastAPI) streaming &mdash; RPS matrix</h1>
  <p class="meta">Generated: $(Get-Date -Format o) | DURATION=$Duration | STREAM_COUNT=$StreamCount | SERVER_DELAY_MS=$ServerDelayMs</p>
  $($chartBlocks -join "`n  ")
  <script>
    $($chartScripts -join "`n")
  </script>
</body>
</html>
"@

  Set-Content -Path $htmlPath -Value $html -Encoding utf8

  Write-Host "`n=== Matrix run complete ==="
  Write-Host "CSV:  $(Resolve-Path -Relative $csvPath)"
  Write-Host "JSON: $(Resolve-Path -Relative $jsonPath)"
  Write-Host "HTML report (open in a browser): $(Resolve-Path -Relative $htmlPath)"
}
finally {
  Stop-Server
}
