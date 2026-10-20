#requires -Version 7.2
<#
.SYNOPSIS
    Small shared helpers used by every harness script: native exit-code
    assertion, JSON read/write, slugs and safe property access.
#>

Set-StrictMode -Version Latest

function Assert-LastExitCode {
    <#
    .SYNOPSIS
        Throws when the last native command exited with a non-zero code.
    #>
    param(
        # The command that just ran, with parameters useful for diagnosing a failure.
        [Parameter(Mandatory = $true)]
        [string] $Hint
    )

    if ($LASTEXITCODE -ne 0) {
        throw "Command failed with exit code ${LASTEXITCODE}: $Hint"
    }
}

function Get-AttemptArtifactFileName {
    <#
    .SYNOPSIS
        Name of a per-attempt evidence artifact, shared by the builder, the
        judge and the pipeline.
    #>
    param(
        # Artifact kind written once per attempt.
        [Parameter(Mandatory = $true)]
        [ValidateSet('run-result', 'judge-verdict', 'judge-merged')]
        [string] $Kind,

        [Parameter(Mandatory = $true)]
        [int] $Attempt
    )

    return "$Kind-$Attempt.json"
}

function Get-PropertyValue {
    <#
    .SYNOPSIS
        Reads a property from a PSCustomObject or dictionary without tripping
        Set-StrictMode when it is absent.
    #>
    param(
        # Object parsed from JSON, a hashtable, or $null.
        [Parameter(Mandatory = $false)]
        [AllowNull()]
        [object] $InputObject,

        # Property or key name; dots descend into nested objects.
        [Parameter(Mandatory = $true)]
        [string] $Name,

        # Returned when any segment of the path is missing.
        [object] $Default = $null
    )

    $current = $InputObject
    foreach ($segment in $Name.Split('.')) {
        if ($null -eq $current) { $current = $Default; break }
        if ($current -is [System.Collections.IDictionary]) {
            if (-not $current.Contains($segment)) { $current = $Default; break }
            $current = $current[$segment]
            continue
        }
        $property = $current.PSObject.Properties[$segment]
        if (-not $property) { $current = $Default; break }
        $current = $property.Value
    }
    if ($null -eq $current) { $current = $Default }
    # Returned, not emitted with -NoEnumerate: every caller wraps the result in @(...), and an
    # emitted collection would become a one-element array holding the collection.
    return $current
}

function Read-JsonFile {
    <#
    .SYNOPSIS
        Reads a JSON file into an object, returning $null when it does not exist.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,

        # Return hashtables instead of PSCustomObjects, so keys can be added.
        [switch] $AsHashtable
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        return $null
    }
    $raw = Get-Content -LiteralPath $Path -Raw -Encoding UTF8
    if (-not $raw -or -not $raw.Trim()) {
        return $null
    }
    return $raw | ConvertFrom-Json -AsHashtable:$AsHashtable
}

function New-DirectoryIfMissing {
    <#
    .SYNOPSIS
        Creates a directory when it does not exist and returns its full path.
    #>
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '',
        Justification = 'Creates harness output folders; callers own the ShouldProcess decision.')]
    param(
        [Parameter(Mandatory = $true)]
        [AllowEmptyString()]
        [string] $Path
    )

    if (-not $Path) { return $null }
    if (Test-Path -LiteralPath $Path -PathType Container) {
        return (Get-Item -LiteralPath $Path).FullName
    }
    return (New-Item -ItemType Directory -Path $Path -Force).FullName
}

function Write-JsonFile {
    <#
    .SYNOPSIS
        Writes an object as UTF-8 JSON, creating the parent directory.
    #>
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '',
        Justification = 'Writes harness evidence files inside the run or workspace folder.')]
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,

        [Parameter(Mandatory = $true)]
        [AllowNull()]
        [object] $InputObject,

        [int] $Depth = 12
    )

    $null = New-DirectoryIfMissing -Path (Split-Path -Path $Path -Parent)
    $InputObject | ConvertTo-Json -Depth $Depth | Set-Content -LiteralPath $Path -Encoding UTF8
    return $Path
}

function ConvertTo-Slug {
    <#
    .SYNOPSIS
        Lowercase, hyphen-separated, filesystem-safe form of a name.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $Text
    )

    $slug = $Text.ToLowerInvariant() -replace '[^a-z0-9]+', '-'
    return $slug.Trim('-')
}

function New-RunId {
    <#
    .SYNOPSIS
        Run identifier in the contract's '<utc yyyyMMdd-HHmmss>-<slug>' shape.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $ProjectName
    )

    return "$([DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'))-$(ConvertTo-Slug -Text $ProjectName)"
}

function Get-TruncatedText {
    <#
    .SYNOPSIS
        Shortens text to a maximum length, marking that it was cut.
    #>
    param(
        [AllowNull()]
        [AllowEmptyString()]
        [string] $Text,

        [int] $MaximumLength = 2000
    )

    if (-not $Text) { return $Text }
    if ($Text.Length -le $MaximumLength) { return $Text }
    return $Text.Substring(0, $MaximumLength) + "`n[... truncated at $MaximumLength characters]"
}

function Get-TailText {
    <#
    .SYNOPSIS
        Last N lines of a text file that are not runtime noise, or an empty string when it is missing.
    .DESCRIPTION
        Playwright workers each print Node's NO_COLOR/FORCE_COLOR warning; an associationsite fix brief's 40-line e2e
        evidence was nothing but those warnings, with the failing test cut off above them.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,

        [int] $LineCount = 30
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return '' }
    $noise = "Warning: The 'NO_COLOR' env is ignored|^\s*\(Use ``node --trace-warnings|^\s*$"
    $lines = @(Get-Content -LiteralPath $Path -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -notmatch $noise } | Select-Object -Last $LineCount)
    return ($lines -join "`n")
}

function Invoke-SqlNonQuery {
    <#
    .SYNOPSIS
        Runs a non-query T-SQL statement against a SQL Server instance, using
        whichever client this machine has: Microsoft.Data.SqlClient,
        System.Data.SqlClient, the SqlServer module, or sqlcmd.
    #>
    [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '',
        Justification = 'Callers own the ShouldProcess decision for the database operation.')]
    param(
        [Parameter(Mandatory = $true)]
        [string] $SqlServer,

        [Parameter(Mandatory = $true)]
        [string] $Query,

        # Catalog to connect to; master is right for create/drop/backup.
        [string] $Database = 'master',

        [int] $TimeoutSeconds = 300
    )

    $connectionString = "Data Source=$SqlServer;Initial Catalog=$Database;Integrated Security=True;Encrypt=False;Connect Timeout=60;"
    foreach ($clientType in @('Microsoft.Data.SqlClient.SqlConnection', 'System.Data.SqlClient.SqlConnection')) {
        $type = $clientType -as [type]
        if (-not $type) { continue }
        $connection = $type::new($connectionString)
        $connection.Open()
        try {
            $command = $connection.CreateCommand()
            $command.CommandText = $Query
            $command.CommandTimeout = $TimeoutSeconds
            $null = $command.ExecuteNonQuery()
            return $true
        }
        finally {
            $connection.Close()
        }
    }

    if (Get-Command Invoke-Sqlcmd -ErrorAction SilentlyContinue) {
        Invoke-Sqlcmd -ServerInstance $SqlServer -Database $Database -Query $Query -QueryTimeout $TimeoutSeconds | Out-Null
        return $true
    }
    if (Get-Command sqlcmd -ErrorAction SilentlyContinue) {
        sqlcmd -S $SqlServer -d $Database -Q $Query -b | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "sqlcmd failed with exit code ${LASTEXITCODE} on $SqlServer." }
        return $true
    }
    throw "No SQL client is available on this machine (tried Microsoft.Data.SqlClient, System.Data.SqlClient, Invoke-Sqlcmd and sqlcmd)."
}

function Invoke-SqlQuery {
    <#
    .SYNOPSIS
        Rows of a read-only query, as hashtables.
    #>
    param(
        [Parameter(Mandatory = $true)] [string] $SqlServer,
        [Parameter(Mandatory = $true)] [string] $Database,
        [Parameter(Mandatory = $true)] [string] $Query
    )

    $connection = [System.Data.SqlClient.SqlConnection]::new("Data Source=$SqlServer;Initial Catalog=$Database;Integrated Security=True;Encrypt=False;Connect Timeout=60;")
    $connection.Open()
    try {
        $command = $connection.CreateCommand()
        $command.CommandText = $Query
        $reader = $command.ExecuteReader()
        $rows = [System.Collections.Generic.List[hashtable]]::new()
        while ($reader.Read()) {
            $row = @{}
            for ($index = 0; $index -lt $reader.FieldCount; $index++) { $row[$reader.GetName($index)] = $reader.GetValue($index) }
            $rows.Add($row)
        }
        return $rows.ToArray()
    }
    finally {
        $connection.Close()
    }
}

function Get-NativeToolCommand {
    <#
    .SYNOPSIS
        FilePath and ArgumentList for a Node-ecosystem tool. On Windows npm and
        npx are batch shims that CreateProcess cannot launch correctly, so they
        go through cmd.exe; elsewhere the name is the executable.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $Name,

        [AllowEmptyCollection()]
        [string[]] $Argument = @()
    )

    if ($IsWindows) {
        return [ordered]@{ FilePath = 'cmd.exe'; ArgumentList = @('/d', '/s', '/c', $Name) + $Argument }
    }
    return [ordered]@{ FilePath = $Name; ArgumentList = $Argument }
}

function Invoke-NativeCommand {
    <#
    .SYNOPSIS
        Runs a native command in a working directory, capturing stdout and
        stderr to a log file, and returns the exit code and the log path.
    #>
    param(
        [Parameter(Mandatory = $true)]
        [string] $FilePath,

        [Parameter(Mandatory = $true)]
        [AllowEmptyCollection()]
        [string[]] $ArgumentList,

        [Parameter(Mandatory = $true)]
        [string] $WorkingDirectory,

        # File that receives the merged stdout/stderr of the command.
        [Parameter(Mandatory = $true)]
        [string] $LogPath,

        # Extra environment variables set on the child process only.
        [System.Collections.IDictionary] $EnvironmentVariable,

        [int] $TimeoutMinutes = 60
    )

    $null = New-DirectoryIfMissing -Path (Split-Path -Path $LogPath -Parent)
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $FilePath
    foreach ($argument in $ArgumentList) { $startInfo.ArgumentList.Add($argument) }
    $startInfo.WorkingDirectory = $WorkingDirectory
    $startInfo.UseShellExecute = $false
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    if ($EnvironmentVariable) {
        foreach ($key in $EnvironmentVariable.Keys) { $startInfo.Environment[$key] = [string] $EnvironmentVariable[$key] }
    }

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    $null = $process.Start()
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $timedOut = $false
    if (-not $process.WaitForExit($TimeoutMinutes * 60 * 1000)) {
        $timedOut = $true
        $process.Kill($true)
        $process.WaitForExit()
    }
    $stopwatch.Stop()

    $commandLine = "$FilePath $($ArgumentList -join ' ')"
    $body = @(
        "# $commandLine"
        "# cwd: $WorkingDirectory"
        $stdoutTask.Result
        $stderrTask.Result
    ) -join "`n"
    Set-Content -LiteralPath $LogPath -Value $body -Encoding UTF8

    return [ordered]@{
        Command  = $commandLine
        ExitCode = if ($timedOut) { 124 } else { $process.ExitCode }
        TimedOut = $timedOut
        LogPath  = $LogPath
        Seconds  = [Math]::Round($stopwatch.Elapsed.TotalSeconds, 1)
        StdOut   = $stdoutTask.Result
        StdErr   = $stderrTask.Result
    }
}

Export-ModuleMember -Function Assert-LastExitCode, ConvertTo-Slug, Get-AttemptArtifactFileName, Get-NativeToolCommand,
Get-PropertyValue, Get-TailText, Get-TruncatedText, Invoke-NativeCommand, Invoke-SqlNonQuery, Invoke-SqlQuery, New-DirectoryIfMissing,
New-RunId, Read-JsonFile, Write-JsonFile
