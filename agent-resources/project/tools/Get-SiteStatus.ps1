#requires -Version 7.2
<#
.SYNOPSIS
    Reports whether this site's process is alive and its health endpoint answers.

.EXAMPLE
    pwsh tools/Get-SiteStatus.ps1
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'modules/site.psm1') -Force

$workspacePath = Split-Path -Path $PSScriptRoot -Parent
$status = Get-SiteStatus -WorkspacePath $workspacePath
Write-Information "running=$($status.Running) healthy=$($status.Healthy) pid=$($status.ProcessId) bindings=$($status.BindingUrls)" -InformationAction Continue
return $status
