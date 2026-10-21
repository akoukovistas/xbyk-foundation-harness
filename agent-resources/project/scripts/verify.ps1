#requires -Version 7.2
<#
.SYNOPSIS
    Runs the same deterministic gates the build harness runs, so the work in
    this session can be made green before it is judged.

.DESCRIPTION
    Reads .harness/current-stage.json, which the harness writes when a stage
    starts: the stage id, the resolved stage spec, the gate list and where gate
    results belong. Every gate is the harness's own gate runner - there is no
    second implementation that could disagree with it: `kfb gate` when the
    harness is the Node foundation tool (<harnessRoot>/bin/kfb.mjs), else the
    PowerShell harness's scripts/Invoke-StageGate.ps1.

    Run this before you finish. A gate finding names the requirement and the
    evidence; it never suggests a fix.

.EXAMPLE
    pwsh scripts/verify.ps1

.EXAMPLE
    pwsh scripts/verify.ps1 -Gate build,ci-xml
#>
[CmdletBinding()]
param(
    # Run only these gates instead of the stage's whole list.
    [string[]] $Gate,

    # Keep going after the first blocker instead of stopping there.
    [switch] $ContinueOnFailure
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# kfb gate exits 1 for a red gate; that is a verdict, not an error of this script.
$PSNativeCommandUseErrorActionPreference = $false

$workspacePath = Split-Path -Path $PSScriptRoot -Parent
$stagePath = Join-Path $workspacePath '.harness/current-stage.json'
if (-not (Test-Path -LiteralPath $stagePath -PathType Leaf)) {
    throw "No stage is active in this workspace ($stagePath is missing), so there is nothing to verify."
}
$stage = Get-Content -LiteralPath $stagePath -Raw -Encoding UTF8 | ConvertFrom-Json

# The Node harness runs a gate as `node bin/kfb.mjs gate`; the PowerShell harness through Invoke-StageGate.ps1.
$kfbScript = Join-Path $stage.harnessRoot 'bin/kfb.mjs'
$gateScript = Join-Path $stage.harnessRoot 'scripts/Invoke-StageGate.ps1'
$useKfb = Test-Path -LiteralPath $kfbScript -PathType Leaf
if ($useKfb) {
    $node = Get-Command -Name 'node' -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node) {
        throw "Node.js is not on PATH; the build harness at $($stage.harnessRoot) runs its gates with node."
    }
} elseif (-not (Test-Path -LiteralPath $gateScript -PathType Leaf)) {
    throw "The build harness is not reachable at $($stage.harnessRoot); cannot run the gates."
}

# `pwsh -File verify.ps1 -Gate a,b` hands the script one string, not two gates.
$gatesToRun = if ($Gate) { @($Gate | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ }) } else { @($stage.gates) }
$unknownGates = @($gatesToRun | Where-Object { $_ -notin @($stage.gates) })
if ($unknownGates.Count -gt 0) {
    throw "Not a gate of this stage: $($unknownGates -join ', '). The stage's gates are: $(@($stage.gates) -join ', ')."
}
$results = [System.Collections.Generic.List[object]]::new()
$failedGates = [System.Collections.Generic.List[string]]::new()

foreach ($gateId in $gatesToRun) {
    Write-Information "--- gate $gateId" -InformationAction Continue
    $outPath = Join-Path $stage.evidencePath "gates/gate-$gateId.json"
    if ($useKfb) {
        # kfb gate writes gate-<id>.json to the same place. Its stdout is one JSON summary (exit 0 passed, 1 blocker,
        # 2 harness error); its stderr (warnings) goes straight to this console.
        $summaryText = & $node.Source $kfbScript gate --workspace $workspacePath --gate $gateId --json
        $kfbExitCode = $LASTEXITCODE
        if ($kfbExitCode -notin 0, 1) {
            $reason = try { ($summaryText -join "`n" | ConvertFrom-Json).error } catch { $null }
            if (-not $reason) { $reason = "kfb gate exited $kfbExitCode" }
            throw "verify.ps1: gate $gateId could not run: $reason"
        }
    } else {
        & $gateScript -Gate $gateId -WorkspacePath $workspacePath -SpecPath $stage.specPath `
            -OutPath $outPath -StageId $stage.stageId -RepositoryRoot $stage.harnessRoot | Out-Null
    }
    $result = Get-Content -LiteralPath $outPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $results.Add($result)

    $blockers = @($result.findings | Where-Object { $_.severity -eq 'blocker' })
    if ($blockers.Count -eq 0) {
        Write-Information "    passed" -InformationAction Continue
        continue
    }
    $failedGates.Add($gateId)
    foreach ($blocker in $blockers) {
        Write-Information "    BLOCKER $($blocker.requirement)" -InformationAction Continue
        Write-Information "      $($blocker.evidence)" -InformationAction Continue
        if ($blocker.reproduce) { Write-Information "      reproduce: $($blocker.reproduce)" -InformationAction Continue }
    }
    if (-not $ContinueOnFailure) { break }
}

if ($failedGates.Count -gt 0) {
    throw "verify.ps1: $($failedGates.Count) gate(s) failed: $($failedGates -join ', '). Fix them and run this again."
}
Write-Information "verify.ps1: all $($results.Count) gate(s) passed." -InformationAction Continue
return $results.ToArray()
