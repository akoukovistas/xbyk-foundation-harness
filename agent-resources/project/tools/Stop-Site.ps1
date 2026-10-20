#requires -Version 7.2
<#
.SYNOPSIS
    Stops this site, releasing the build output a `dotnet build` needs.

.DESCRIPTION
    A running site holds bin\...\{{PROJECT_NAME}}.Web.dll open, so a build while
    it runs fails with MSB3021/MSB3027. Stop it, build, start it again - or just
    use tools/Restart-Site.ps1, which does all three.

.EXAMPLE
    pwsh tools/Stop-Site.ps1
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'modules/site.psm1') -Force

$workspacePath = Split-Path -Path $PSScriptRoot -Parent
$stopped = Stop-Site -WorkspacePath $workspacePath
if (-not $stopped) { Write-Information 'No site was running.' -InformationAction Continue }
return $stopped
