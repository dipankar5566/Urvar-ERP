<#
.SYNOPSIS
  Nightly pg_dump of this box's live Postgres database(s) — originally ERP,
  CRM and HR as Phase 0 of the ERP/CRM/HR unification roadmap (see
  C:\Users\ADMIN\.claude\plans\we-want-to-merge-sparkling-flute.md); now just
  urvar_erp_dev, since the Phase 6 cutover (2026-12-17) made it the only live
  database — urvar_crm and urvar_hr were dropped the same day, after a final
  backup and past their planned retention window.

.DESCRIPTION
  Reads the connection host/port/user/password out of this repo's .env
  DATABASE_URL (never hardcodes credentials) and dumps each database in
  Postgres custom format to its own D:\Backups\<dbname>\ folder, pruning
  dumps older than $RetentionDays. Modeled on D:\urvar-crm\scripts\backup-db.ps1,
  originally generalized to cover three databases from one scheduled task
  instead of one per app.

  A failed/missing pg_dump.exe exits non-zero with a specific error rather
  than silently doing nothing — Task Scheduler's "Last Run Result" and this
  script's own log are the only signals anyone will see, so silence here
  would look identical to success. One database's failure does not stop the
  others from being attempted.
#>

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EnvFile = Join-Path $RepoRoot ".env"
$BackupRoot = "D:\Backups"
$RetentionDays = 14
$Databases = @("urvar_erp_dev")

function Read-EnvVar {
    param([string]$Name, [string]$Path)
    if (-not (Test-Path $Path)) {
        throw "Cannot find .env at $Path"
    }
    $line = Get-Content $Path | Where-Object { $_ -match "^\s*$Name\s*=" } | Select-Object -First 1
    if (-not $line) {
        throw ".env has no $Name entry"
    }
    return ($line -replace "^\s*$Name\s*=\s*`"?([^`"]*)`"?\s*$", '$1')
}

$databaseUrl = Read-EnvVar -Name "DATABASE_URL" -Path $EnvFile

# postgresql://user:pass@host:port/dbname — dbname is swapped per database below.
if ($databaseUrl -notmatch '^postgresql://(?<user>[^:]+):(?<pass>[^@]+)@(?<host>[^:/]+):(?<port>\d+)/') {
    throw "DATABASE_URL in .env did not match the expected postgresql://user:pass@host:port/db shape"
}
$dbUser = $Matches.user
$dbPass = $Matches.pass
$dbHost = $Matches.host
$dbPort = $Matches.port

$pgDumpCandidates = @(
    "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe"
)
$pgDump = $pgDumpCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $pgDump) {
    $found = Get-Command pg_dump.exe -ErrorAction SilentlyContinue
    if ($found) { $pgDump = $found.Source }
}
if (-not $pgDump) {
    throw "pg_dump.exe not found at the standard PostgreSQL 18 install path or on PATH. No backups ran."
}

$logFile = Join-Path $BackupRoot "backup-log.txt"
if (-not (Test-Path $BackupRoot)) {
    New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null
}

function Write-Log {
    param([string]$Message)
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
    Add-Content -Path $logFile -Value $line
}

$failures = @()
$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"

foreach ($dbName in $Databases) {
    $backupDir = Join-Path $BackupRoot $dbName
    if (-not (Test-Path $backupDir)) {
        New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
    }
    $dumpFile = Join-Path $backupDir "$($dbName)_$timestamp.dump"

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $env:PGPASSWORD = $dbPass
    try {
        & $pgDump -h $dbHost -p $dbPort -U $dbUser -Fc -f $dumpFile $dbName
        $exitCode = $LASTEXITCODE
    } finally {
        # Scoped to this process only — never passed as a CLI arg, which Task
        # Scheduler history and `wmic process get commandline` could expose.
        Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
    }
    $sw.Stop()

    if ($exitCode -ne 0) {
        Write-Log "FAILED db=$dbName file=$dumpFile durationMs=$($sw.ElapsedMilliseconds) exitCode=$exitCode"
        if (Test-Path $dumpFile) { Remove-Item $dumpFile -Force -ErrorAction SilentlyContinue }
        $failures += $dbName
        continue
    }

    Write-Log "OK db=$dbName file=$dumpFile durationMs=$($sw.ElapsedMilliseconds)"

    $cutoff = (Get-Date).AddDays(-$RetentionDays)
    Get-ChildItem -Path $backupDir -Filter "$($dbName)_*.dump" |
        Where-Object { $_.LastWriteTime -lt $cutoff } |
        ForEach-Object {
            Remove-Item $_.FullName -Force
            Write-Log "Pruned old backup: $($_.Name)"
        }
}

if ($failures.Count -gt 0) {
    throw "pg_dump failed for: $($failures -join ', ')"
}

exit 0
