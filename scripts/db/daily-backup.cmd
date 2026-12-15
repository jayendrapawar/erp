@echo off
rem Daily LIVE database backup to Google Drive (audit OPS-02, owner 15 Dec 2026).
rem Run by Windows Task Scheduler once a day at a working hour (the database is awake then anyway).
rem
rem   daily-backup.cmd "G:\My Drive\Shayona backups"            backs up LIVE with the read-only login (.env.backup)
rem   daily-backup.cmd "C:\some\folder" .env.local               same against TEST, for trying it out
rem
rem Writes FOLDER\ENDPOINT\TIME\*.jsonl.gz + manifest.json, verified; keeps 30 days.
rem Leaves LAST-BACKUP-OK.txt or LAST-BACKUP-FAILED.txt in the folder, so the result shows in Google Drive.
rem Setup on the office PC: docs\runbooks\daily-backup-setup.md. Details: backups\daily-backup.log in the project folder. Restore: docs\runbooks\production-release.md.
setlocal
cd /d "%~dp0..\.."
set "OUT=%~1"
set "ENVFILE=%~2"
if "%ENVFILE%"=="" set "ENVFILE=.env.backup"
if "%OUT%"=="" (echo Give the Google Drive backup folder. & exit /b 1)
if not exist backups mkdir backups
if not exist "%OUT%\" (echo %DATE% %TIME% backup folder not found: %OUT%>> backups\daily-backup.log & exit /b 1)
echo ==== %DATE% %TIME% %ENVFILE% ====>> backups\daily-backup.log
call npx tsx scripts\db\backup.ts --env-file %ENVFILE% --out "%OUT%" --gzip --keep-days 30 >> backups\daily-backup.log 2>&1
if errorlevel 1 goto failed
del "%OUT%\LAST-BACKUP-FAILED.txt" 2>nul
echo Backup OK %DATE% %TIME% (%ENVFILE%)> "%OUT%\LAST-BACKUP-OK.txt"
exit /b 0
:failed
echo Backup FAILED %DATE% %TIME% (%ENVFILE%) - see backups\daily-backup.log on the backup computer> "%OUT%\LAST-BACKUP-FAILED.txt"
exit /b 1
