#requires -Version 7.2
<#
.SYNOPSIS
    Lifecycle of the generated Xperience site: start, stop, restart, readiness
    probe and status, tracked through .harness/site.pid.

.DESCRIPTION
    The site stays up while a builder session runs - the Management MCP builds
    its toolset from the running app's OpenAPI document at startup, so a dead
    app means a tool-less session. Kentico parses the application's own command
    line and rejects --urls, so bindings are passed as ASPNETCORE_URLS with
    --no-launch-profile.
#>

Set-StrictMode -Version Latest

Import-Module (Join-Path $PSScriptRoot 'utils.psm1')

function Get-SitePidPath {
    <#
    .SYNOPSIS
        Path of the workspace's site pid record.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $WorkspacePath
    )

    return Join-Path $WorkspacePath '.harness/site.pid'
}

function Get-SiteHealthUrl {
    <#
    .SYNOPSIS
        The harness health endpoint on a site origin.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $Origin
    )

    return "$($Origin.TrimEnd('/'))/_harness/health"
}

function Wait-SiteReady {
    <#
    .SYNOPSIS
        Polls the health endpoint until it answers 200, failing fast when the
        site process exits first.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $HealthUrl,

        # Site process to watch; when it exits early the wait fails immediately.
        [System.Diagnostics.Process] $SiteProcess,

        [int] $TimeoutSeconds = 300,

        # Log file named in the failure message.
        [string] $LogPath
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $lastProbeError = 'no probe attempted yet'
    while ($true) {
        if ($SiteProcess -and $SiteProcess.HasExited) {
            throw "The site process exited early with code $($SiteProcess.ExitCode). See $LogPath."
        }
        try {
            $response = Invoke-WebRequest -Uri $HealthUrl -TimeoutSec 5 -SkipCertificateCheck
            if ($response.StatusCode -eq 200) { return $HealthUrl }
            $lastProbeError = "HTTP $($response.StatusCode)"
        }
        catch {
            $lastProbeError = $_.Exception.Message
        }
        if ((Get-Date) -gt $deadline) {
            throw "The site at $HealthUrl was not ready within $TimeoutSeconds seconds (last probe: $lastProbeError). See $LogPath."
        }
        Start-Sleep -Seconds 2
    }
}

function Start-Site {
    <#
    .SYNOPSIS
        Starts the built site on the workspace's bindings and waits until its
        health endpoint answers. Reuses an already running instance.
    #>
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '',
        Justification = 'Starts the throwaway workspace site; the pipeline owns the ShouldProcess decision.')]
    param(
        [Parameter(Mandatory = $true)]
        [string] $WorkspacePath,

        # Project folder passed to dotnet run; defaults to workspace-info.json's projectPath.
        [string] $ProjectPath,

        # Semicolon-separated ASPNETCORE_URLS value; defaults to workspace-info.json's bindingUrls.
        [string] $BindingUrls,

        # Origin whose /_harness/health is polled; defaults to the first binding.
        [string] $ProbeOrigin,

        # Extra environment variables for the site process only.
        [System.Collections.IDictionary] $EnvironmentVariable,

        [int] $TimeoutSeconds = 300,

        # Build before starting instead of requiring an up-to-date build output.
        [switch] $Build
    )

    $info = Read-JsonFile -Path (Join-Path $WorkspacePath 'workspace-info.json')
    if (-not $ProjectPath) { $ProjectPath = [string] (Get-PropertyValue -InputObject $info -Name 'projectPath') }
    if (-not $BindingUrls) { $BindingUrls = [string] (Get-PropertyValue -InputObject $info -Name 'bindingUrls') }
    if (-not $ProjectPath -or -not $BindingUrls) {
        throw "Cannot start the site: projectPath/bindingUrls are neither given nor recorded in $WorkspacePath\workspace-info.json."
    }
    if (-not $ProbeOrigin) { $ProbeOrigin = ($BindingUrls -split ';')[0] }
    $healthUrl = Get-SiteHealthUrl -Origin $ProbeOrigin

    $status = Get-SiteStatus -WorkspacePath $WorkspacePath -ProbeOrigin $ProbeOrigin
    if ($status.Running -and $status.Healthy) {
        Write-Information "The site is already running (pid $($status.ProcessId)) on $ProbeOrigin." -InformationAction Continue
        return $status
    }
    if ($status.Running) { Stop-Site -WorkspacePath $WorkspacePath }

    $harnessDirectory = New-DirectoryIfMissing -Path (Join-Path $WorkspacePath '.harness')
    $outLog = Join-Path $harnessDirectory 'site.out.log'
    $errLog = Join-Path $harnessDirectory 'site.err.log'

    $arguments = @('run', '--project', $ProjectPath, '--no-launch-profile')
    if (-not $Build) { $arguments += '--no-build' }

    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = 'dotnet'
    foreach ($argument in $arguments) { $startInfo.ArgumentList.Add($argument) }
    $startInfo.WorkingDirectory = $WorkspacePath
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    # Kentico parses the application's command line itself and rejects --urls.
    $startInfo.Environment['ASPNETCORE_URLS'] = $BindingUrls
    # --no-launch-profile drops the profile's environment; the management API needs Development.
    $startInfo.Environment['ASPNETCORE_ENVIRONMENT'] = 'Development'
    if ($EnvironmentVariable) {
        foreach ($key in $EnvironmentVariable.Keys) { $startInfo.Environment[$key] = [string] $EnvironmentVariable[$key] }
    }

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    $null = $process.Start()
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()

    $record = [ordered]@{
        processId   = $process.Id
        startedAt   = [DateTimeOffset]::UtcNow.ToString('o')
        bindingUrls = $BindingUrls
        healthUrl   = $healthUrl
        projectPath = $ProjectPath
        outLog      = $outLog
        errLog      = $errLog
    }
    $null = Write-JsonFile -Path (Get-SitePidPath -WorkspacePath $WorkspacePath) -InputObject $record

    try {
        $null = Wait-SiteReady -HealthUrl $healthUrl -SiteProcess $process -TimeoutSeconds $TimeoutSeconds -LogPath $errLog
    }
    catch {
        # The readers only complete once the pipes close, which a kill guarantees.
        if (-not $process.HasExited) { try { $process.Kill($true) } catch { Write-Verbose "Kill failed: $_" } }
        Set-Content -LiteralPath $outLog -Value $stdoutTask.Result -Encoding UTF8
        Set-Content -LiteralPath $errLog -Value $stderrTask.Result -Encoding UTF8
        Remove-Item -LiteralPath (Get-SitePidPath -WorkspacePath $WorkspacePath) -Force -ErrorAction SilentlyContinue
        throw
    }

    Write-Information "Site up on $BindingUrls (pid $($process.Id))." -InformationAction Continue
    return Get-SiteStatus -WorkspacePath $WorkspacePath -ProbeOrigin $ProbeOrigin
}

function Stop-Site {
    <#
    .SYNOPSIS
        Stops the site recorded in .harness/site.pid, killing the whole process
        tree so the build output is released.
    #>
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '',
        Justification = 'Stops the throwaway workspace site; the pipeline owns the ShouldProcess decision.')]
    param(
        [Parameter(Mandatory = $true)]
        [string] $WorkspacePath
    )

    $pidPath = Get-SitePidPath -WorkspacePath $WorkspacePath
    $record = Read-JsonFile -Path $pidPath
    if (-not $record) {
        Write-Verbose "No site pid record in $WorkspacePath; nothing to stop."
        return $false
    }
    $processId = [int] (Get-PropertyValue -InputObject $record -Name 'processId' -Default 0)
    $stopped = $false
    if ($processId -gt 0) {
        $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
        if ($process) {
            # dotnet run spawns the actual host as a child; kill the whole tree.
            try { $process.Kill($true) } catch { Write-Warning "Killing the site process tree failed: $_" }
            $null = $process.WaitForExit(60000)
            $stopped = $true
        }
    }
    Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
    if ($stopped) { Write-Information "Site stopped (pid $processId)." -InformationAction Continue }
    return $stopped
}

function Get-SiteStatus {
    <#
    .SYNOPSIS
        Whether the workspace's site process is alive and its health endpoint
        answers.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $WorkspacePath,

        [string] $ProbeOrigin
    )

    $record = Read-JsonFile -Path (Get-SitePidPath -WorkspacePath $WorkspacePath)
    $processId = [int] (Get-PropertyValue -InputObject $record -Name 'processId' -Default 0)
    $running = $false
    if ($processId -gt 0) {
        $running = [bool] (Get-Process -Id $processId -ErrorAction SilentlyContinue)
    }

    $healthUrl = [string] (Get-PropertyValue -InputObject $record -Name 'healthUrl')
    if ($ProbeOrigin) { $healthUrl = Get-SiteHealthUrl -Origin $ProbeOrigin }

    $healthy = $false
    if ($healthUrl) {
        try {
            $response = Invoke-WebRequest -Uri $healthUrl -TimeoutSec 5 -SkipCertificateCheck
            $healthy = $response.StatusCode -eq 200
        }
        catch {
            Write-Verbose "Health probe $healthUrl failed: $($_.Exception.Message)"
        }
    }

    return [ordered]@{
        Running     = $running
        Healthy     = $healthy
        ProcessId   = $processId
        HealthUrl   = $healthUrl
        BindingUrls = [string] (Get-PropertyValue -InputObject $record -Name 'bindingUrls')
        OutLog      = [string] (Get-PropertyValue -InputObject $record -Name 'outLog')
        ErrLog      = [string] (Get-PropertyValue -InputObject $record -Name 'errLog')
    }
}

function Restart-Site {
    <#
    .SYNOPSIS
        Stops the site, rebuilds the solution and starts it again - the only
        sanctioned way to pick up a code change, because a running site holds
        the build output open.
    #>
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '',
        Justification = 'Restarts the throwaway workspace site; the pipeline owns the ShouldProcess decision.')]
    param(
        [Parameter(Mandatory = $true)]
        [string] $WorkspacePath,

        # Solution file built between stop and start; defaults to workspace-info.json's solutionPath.
        [string] $SolutionPath,

        [string] $ProjectPath,

        [string] $BindingUrls,

        [string] $ProbeOrigin,

        [System.Collections.IDictionary] $EnvironmentVariable,

        [int] $TimeoutSeconds = 300,

        # Skip the build (use when the caller has just built).
        [switch] $NoBuild
    )

    $null = Stop-Site -WorkspacePath $WorkspacePath
    if (-not $NoBuild) {
        $info = Read-JsonFile -Path (Join-Path $WorkspacePath 'workspace-info.json')
        if (-not $SolutionPath) { $SolutionPath = [string] (Get-PropertyValue -InputObject $info -Name 'solutionPath') }
        if (-not $SolutionPath) { throw 'Cannot rebuild: no -SolutionPath and none recorded in workspace-info.json.' }
        $build = Invoke-NativeCommand -FilePath 'dotnet' -ArgumentList @('build', $SolutionPath) `
            -WorkingDirectory $WorkspacePath -LogPath (Join-Path $WorkspacePath '.harness/restart-build.log')
        if ($build.ExitCode -ne 0) {
            throw "dotnet build $SolutionPath failed with exit code $($build.ExitCode). See $($build.LogPath)."
        }
    }
    return Start-Site -WorkspacePath $WorkspacePath -ProjectPath $ProjectPath -BindingUrls $BindingUrls `
        -ProbeOrigin $ProbeOrigin -EnvironmentVariable $EnvironmentVariable -TimeoutSeconds $TimeoutSeconds
}

Export-ModuleMember -Function Get-SiteHealthUrl, Get-SitePidPath, Get-SiteStatus, Restart-Site, Start-Site,
Stop-Site, Wait-SiteReady
