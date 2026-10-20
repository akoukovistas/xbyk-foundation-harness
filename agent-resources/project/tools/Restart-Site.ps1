#requires -Version 7.2
<#
.SYNOPSIS
    Stops the site, rebuilds the solution and starts it again. This is the ONLY
    sanctioned way to pick up a code change.

.DESCRIPTION
    A running site holds the build output open, so `dotnet build` fails while it
    runs, and a site started before your change is still serving the old binary -
    which is how a change "does not work" for an hour. Call this after every
    change to C#, Razor or configuration.

.EXAMPLE
    pwsh tools/Restart-Site.ps1
#>
[CmdletBinding()]
param(
    [int] $TimeoutSeconds = 300,

    # Skip the build (use only when you have just built successfully).
    [switch] $NoBuild
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'modules/site.psm1') -Force

$workspacePath = Split-Path -Path $PSScriptRoot -Parent
$status = Restart-Site -WorkspacePath $workspacePath -TimeoutSeconds $TimeoutSeconds -NoBuild:$NoBuild
Write-Information "Site restarted: $($status.HealthUrl) (pid $($status.ProcessId))" -InformationAction Continue
return $status
