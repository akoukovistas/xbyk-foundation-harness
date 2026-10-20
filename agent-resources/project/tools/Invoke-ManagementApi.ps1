#requires -Version 7.2
<#
.SYNOPSIS
    Calls this site's Xperience Management API with the workspace bearer secret.

.DESCRIPTION
    The Management MCP is the preferred way to do content work, but a subagent
    inherits neither MCP servers nor plugin skills - so a subagent that needs to
    create or read content calls this wrapper instead. The secret is read from
    .harness/secrets.json and is never printed.

.EXAMPLE
    pwsh tools/Invoke-ManagementApi.ps1 -Path v1/content-types

.EXAMPLE
    pwsh tools/Invoke-ManagementApi.ps1 -Method POST -Path v1/channels -Body '{ "displayName": "Acme web" }'

.EXAMPLE
    pwsh tools/Invoke-ManagementApi.ps1 -Path v1/openapi.json -NoAuthentication | ConvertTo-Json -Depth 3
#>
[CmdletBinding()]
param(
    # Path under /kentico-api/management/, with or without a leading slash.
    [Parameter(Mandatory = $true)]
    [string] $Path,

    [ValidateSet('GET', 'POST', 'PUT', 'PATCH', 'DELETE')]
    [string] $Method = 'GET',

    # Request body: a JSON string, or any object that ConvertTo-Json can render.
    [object] $Body,

    # Origin of the management API; defaults to the workspace's primary binding.
    [string] $Origin,

    # Omit the Authorization header (the OpenAPI document is served without it).
    [switch] $NoAuthentication,

    [int] $TimeoutSeconds = 60
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$workspacePath = Split-Path -Path $PSScriptRoot -Parent

if (-not $Origin) {
    $infoPath = Join-Path $workspacePath 'workspace-info.json'
    if (-not (Test-Path -LiteralPath $infoPath -PathType Leaf)) {
        throw "No -Origin given and $infoPath is missing."
    }
    $info = Get-Content -LiteralPath $infoPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $Origin = ($info.bindingUrls -split ';')[0]
}

$uri = "$($Origin.TrimEnd('/'))/kentico-api/management/$($Path.TrimStart('/'))"

$headers = @{ Accept = 'application/json' }
if (-not $NoAuthentication) {
    $secretsPath = Join-Path $workspacePath '.harness/secrets.json'
    if (-not (Test-Path -LiteralPath $secretsPath -PathType Leaf)) {
        throw "Management API secret not found: $secretsPath"
    }
    $secret = (Get-Content -LiteralPath $secretsPath -Raw -Encoding UTF8 | ConvertFrom-Json).ManagementApiSecret
    if (-not $secret) { throw "ManagementApiSecret is missing from $secretsPath." }
    $headers['Authorization'] = "Bearer $secret"
}

$arguments = @{
    Uri                  = $uri
    Method               = $Method
    Headers              = $headers
    TimeoutSec           = $TimeoutSeconds
    SkipCertificateCheck = $true
}
if ($null -ne $Body) {
    # The merge-patch endpoints (RFC 7396) answer 415 to application/json.
    $arguments['ContentType'] = if ($Method -eq 'PATCH') { 'application/merge-patch+json' } else { 'application/json' }
    $arguments['Body'] = if ($Body -is [string]) { $Body } else { $Body | ConvertTo-Json -Depth 12 }
}

try {
    return Invoke-RestMethod @arguments
}
catch {
    # The message names the URL and the status, never the secret.
    $statusCode = $_.Exception.Response.StatusCode.value__
    # ErrorDetails is null for a transport failure, and StrictMode turns that null member access into a second error.
    $detail = if ($_.ErrorDetails) { $_.ErrorDetails.Message } else { $_.Exception.Message }
    throw "Management API $Method $uri failed (HTTP $statusCode): $detail"
}
