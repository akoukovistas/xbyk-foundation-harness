#requires -Version 7.2
<#
.SYNOPSIS
    Starts this site on its configured bindings and waits until /_harness/health
    answers. Reuses an instance that is already running.

.DESCRIPTION
    This is one of the four sanctioned ways to run the site. Never pass a
    `--urls` switch to `dotnet run`: Kentico parses the application's own command
    line for its switches (--kxp-codegen, --kxp-ci-restore) and rejects unknown options.
    The bindings come from workspace-info.json and are passed as ASPNETCORE_URLS.

.EXAMPLE
    pwsh tools/Start-Site.ps1
#>
[CmdletBinding()]
param(
    # How long to wait for the health endpoint. A cold Xperience start is slow.
    [int] $TimeoutSeconds = 300,

    # Build before starting instead of requiring an up-to-date build output.
    [switch] $Build
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'modules/site.psm1') -Force

$workspacePath = Split-Path -Path $PSScriptRoot -Parent
$status = Start-Site -WorkspacePath $workspacePath -TimeoutSeconds $TimeoutSeconds -Build:$Build
Write-Information "Site ready: $($status.HealthUrl) (pid $($status.ProcessId))" -InformationAction Continue
return $status
