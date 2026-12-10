<#
.SYNOPSIS
  One-off registration of the daily all-database backup as a Windows
  Scheduled Task — Phase 0 of the ERP/CRM/HR unification roadmap (see
  C:\Users\ADMIN\.claude\plans\we-want-to-merge-sparkling-flute.md).

.DESCRIPTION
  Registers "UrvarAllDbBackup" to run backup-all-db.ps1 daily at 02:00,
  under the account running this registration script (interactive-only
  trigger — no stored password, so this normally does not require
  elevation). Modeled on D:\urvar-crm\scripts\register-backup-task.ps1. If
  this box is ever logged off overnight, the task will not fire; in that
  case, re-register with "Run whether user is logged in or not" instead,
  which does require an elevated schtasks call with a stored credential —
  decide which applies to this box before relying on the schedule.

  CRM's existing "UrvarCrmDbBackup" task and backup-db.ps1 are left as-is;
  this task supersedes it for backup coverage (it now also dumps
  urvar_crm), but nothing here deletes the old task — do that by hand once
  this one has run successfully a few times.
#>

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ScriptPath = Join-Path $RepoRoot "scripts\backup-all-db.ps1"

if (-not (Test-Path $ScriptPath)) {
    throw "Cannot find $ScriptPath"
}

$taskName = "UrvarAllDbBackup"
$action = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$ScriptPath`""

Write-Host "Registering scheduled task '$taskName' to run daily at 02:00..."
schtasks /create /tn $taskName /tr $action /sc daily /st 02:00 /rl LIMITED /f

if ($LASTEXITCODE -ne 0) {
    throw "schtasks /create failed with exit code $LASTEXITCODE"
}

Write-Host "Registered. Verify with: schtasks /query /tn `"$taskName`" /v /fo list"
Write-Host "Run it once manually to confirm it works: schtasks /run /tn `"$taskName`""
