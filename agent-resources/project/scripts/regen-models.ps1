#requires -Version 7.2
<#
.SYNOPSIS
    Regenerates the Xperience model classes after a content-type, reusable-type
    or reusable-field-schema change, and (-Check) proves the checked-in files
    still match the database.

.DESCRIPTION
    Three passes, because one call handles one object type:
      1. ReusableContentTypes   - no --namespace
      2. PageContentTypes       - no --namespace
      3. ReusableFieldSchemas   - --namespace REQUIRED
    A content type generates into the namespace its identifier carries
    (Acme.Article -> namespace Acme), so a literal --namespace on those two calls
    flattens a multi-prefix model into one namespace. Reusable field schemas have
    no such default: omit --namespace there and the generator refuses with
    "You must specify the --namespace option..." AND STILL EXITS 0, so this
    script reads the output, not the exit code.

    Every pass needs --skip-confirmation: without it the generator asks, then
    throws "Cannot read keys..." on any redirected stdin.

.EXAMPLE
    pwsh scripts/regen-models.ps1

.EXAMPLE
    pwsh scripts/regen-models.ps1 -Check
#>
[CmdletBinding()]
param(
    # Namespace the reusable field schema interfaces are generated into.
    [string] $SchemaNamespace = '{{PREFIX}}',

    # Regenerate into a temporary folder and report any difference instead of writing.
    [switch] $Check,

    # Build before generating (the generator runs with --no-build by default).
    [switch] $Build
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$workspacePath = Split-Path -Path $PSScriptRoot -Parent
$projectPath = Join-Path $workspacePath '{{PROJECT_NAME}}.Web'

# The generator's own placeholders. Both the write pass and -Check have to spell the layout the same
# way: given a bare --location the generator writes every file flat into it, so a check that omits
# this pattern compares a flat tree against a nested one and calls every file missing.
$layoutPattern = '{type}/{dataClassNamespace}/{name}'
$modelsFolder = 'Models'

$passes = @(
    [ordered]@{ Type = 'ReusableContentTypes'; Namespace = $null }
    [ordered]@{ Type = 'PageContentTypes'; Namespace = $null }
    [ordered]@{ Type = 'ReusableFieldSchemas'; Namespace = $SchemaNamespace }
)

function Invoke-CodegenPass {
    <#
    .SYNOPSIS
        Runs one codegen pass and fails on the generator's own refusal text.
    #>
    param(
        [Parameter(Mandatory = $true)] [string] $Type,
        [AllowNull()] [string] $Namespace,
        [AllowNull()] [string] $Location
    )

    $arguments = @('run', '--no-launch-profile')
    if (-not $Build) { $arguments += '--no-build' }
    $arguments += @('--kxp-codegen', '--type', $Type, '--skip-confirmation')
    if ($Namespace) { $arguments += @('--namespace', $Namespace) }
    if ($Location) { $arguments += @('--location', $Location) }

    Write-Information "codegen: $Type$(if ($Namespace) { " (namespace $Namespace)" })" -InformationAction Continue
    # --no-launch-profile drops the profile's environment, and Kentico needs Development
    # to find CMSHashStringSalt and the management API secret.
    $previousEnvironment = $env:ASPNETCORE_ENVIRONMENT
    $env:ASPNETCORE_ENVIRONMENT = 'Development'
    # Run inside the web project: `dotnet run` needs the project in its working directory, and the
    # generator's default --location is relative to it. This script lives in <workspace>/scripts/.
    Push-Location -LiteralPath $projectPath
    try {
        $output = & dotnet @arguments 2>&1 | Out-String
    }
    finally {
        Pop-Location
        $env:ASPNETCORE_ENVIRONMENT = $previousEnvironment
    }
    Write-Verbose $output
    if ($LASTEXITCODE -ne 0) {
        throw "The codegen pass for --type $Type exited $LASTEXITCODE.`n$output"
    }
    if ($output -match '(?i)must specify the --namespace|error|exception') {
        throw "The code generator refused the $Type pass (it exits 0 even when it refuses).`n$output"
    }
    return $output
}

if (-not $Check) {
    foreach ($pass in $passes) {
        $null = Invoke-CodegenPass -Type $pass.Type -Namespace $pass.Namespace `
            -Location (Join-Path $modelsFolder $layoutPattern)
    }
    Write-Information 'Model classes regenerated. Remove the "#warning You will need to configure the type info." line and set the display-name column in each changed Models/Classes file.' -InformationAction Continue
    Write-Information 'A running site holds the build output open: use tools/Restart-Site.ps1 before anything references the new classes.' -InformationAction Continue
    return
}

$temporaryPath = Join-Path ([System.IO.Path]::GetTempPath()) "codegen-check-$([guid]::NewGuid().ToString('n').Substring(0, 8))"
$null = New-Item -ItemType Directory -Path $temporaryPath -Force
try {
    foreach ($pass in $passes) {
        $null = Invoke-CodegenPass -Type $pass.Type -Namespace $pass.Namespace `
            -Location (Join-Path $temporaryPath $layoutPattern)
    }

    $differences = [System.Collections.Generic.List[string]]::new()
    foreach ($generated in Get-ChildItem -LiteralPath $temporaryPath -Recurse -File) {
        $relative = [System.IO.Path]::GetRelativePath($temporaryPath, $generated.FullName)
        $committed = Join-Path $projectPath $modelsFolder $relative
        if (-not (Test-Path -LiteralPath $committed -PathType Leaf)) {
            $differences.Add("missing: $relative")
            continue
        }
        $left = (Get-Content -LiteralPath $committed -Raw -Encoding UTF8) -replace "`r`n", "`n"
        $right = (Get-Content -LiteralPath $generated.FullName -Raw -Encoding UTF8) -replace "`r`n", "`n"
        # The codegen reminder line is reviewed and removed by hand after every regeneration.
        $left = $left -replace '(?m)^\s*#warning .*$\r?\n?', ''
        $right = $right -replace '(?m)^\s*#warning .*$\r?\n?', ''
        if ($left -ne $right) { $differences.Add("stale: $relative") }
    }

    if ($differences.Count -gt 0) {
        throw "Generated model classes are out of date ($($differences.Count)):`n$($differences -join "`n")`nRun: pwsh scripts/regen-models.ps1"
    }
    Write-Information 'Generated model classes match the database.' -InformationAction Continue
}
finally {
    Remove-Item -LiteralPath $temporaryPath -Recurse -Force -ErrorAction SilentlyContinue
}

