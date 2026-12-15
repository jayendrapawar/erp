# Daily backup — setting up the office PC

Decided by the owner on 15 Dec 2026 (audit OPS-02): every day at **13:30** the office PC copies the whole LIVE
database into **Google Drive**, keeps the last **30 days**, and uses a **read-only** database login (`backup_reader`),
so the PC can read the data but can never change or delete it.

Each copy is about 1 MB today (compressed), about 30 MB for 30 days, and it grows slowly with the bills.

You need, once: the office PC, about 30 minutes, a pen drive, and the business Google account.

---

## 1. Install three programs (once)

1. **Node.js** (LTS version) — https://nodejs.org → "LTS" → install with the default options.
2. **Git** — https://git-scm.com/download/win → install with the default options.
3. **Google Drive for desktop** — https://www.google.com/drive/download → install, sign in with the **business**
   Google account. Drive then appears in File Explorer as a drive, normally **G:**.
   In Google Drive → My Drive, make a folder named **Shayona backups**.

## 2. Put the project on the PC (once)

Open **Command Prompt** and type (sign in to GitHub when asked):

```
mkdir C:\Shayona
cd C:\Shayona
git clone https://github.com/shayona-footwear/shayona-inventory-managment.git
cd shayona-inventory-managment
npm ci
```

## 3. Copy the read-only login file (once)

The file **`.env.backup`** is in the project folder on the laptop (`D:\Projects\shayona-inventory-managment\.env.backup`).

- Copy it to the pen drive, then into `C:\Shayona\shayona-inventory-managment\` on the office PC.
- **Delete it from the pen drive afterwards.**
- Never send this file by e-mail or WhatsApp.

Do **not** copy `.env.neon` or `.env.local` to the office PC — they hold the full-access logins.

## 4. Try it once by hand

In Command Prompt:

```
cd C:\Shayona\shayona-inventory-managment
scripts\db\daily-backup.cmd "G:\My Drive\Shayona backups"
```

After about half a minute, Google Drive → Shayona backups shows **LAST-BACKUP-OK.txt** and a folder
`ep-fancy-feather-biuadaj5` with today's copy. (If your Drive letter is not G:, use that letter everywhere.)

## 5. Make it run every day at 13:30

Open **PowerShell** (Start → type "PowerShell") and paste these four lines as one block:

```powershell
$a = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c ""C:\Shayona\shayona-inventory-managment\scripts\db\daily-backup.cmd" "G:\My Drive\Shayona backups""'
$t = New-ScheduledTaskTrigger -Daily -At 13:30
$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName 'Shayona daily backup' -Action $a -Trigger $t -Settings $s
```

- "StartWhenAvailable": if the PC was off at 13:30, the backup runs as soon as it is switched on.
- The PC must be **on and signed in** (Google Drive only syncs then).
- To try the task now: `Start-ScheduledTask -TaskName 'Shayona daily backup'`, then check Drive.

## 6. Checking (once a week, 10 seconds)

Open Google Drive → Shayona backups:

| You see | Meaning |
|---|---|
| **LAST-BACKUP-OK.txt** with a recent date inside | All fine. |
| **LAST-BACKUP-FAILED.txt** | The last backup failed. On the office PC open `C:\Shayona\shayona-inventory-managment\backups\daily-backup.log` (the end of the file says why) or ask Claude. |
| LAST-BACKUP-OK.txt with an old date | The task has not run — is the PC on at 13:30? Is the task still in Task Scheduler? |

## 7. Restore test (once a month — Claude can do this on the laptop)

A backup only counts if it can be restored. Download one day's folder from Drive to the laptop and ask Claude to
"restore-test the backup": it is restored into a throw-away area of the TEST database, every table is counted
against the backup, and the area is deleted. Nothing touches LIVE. (Done successfully on 15 Dec 2026.)

## 8. If the office PC is lost, stolen or replaced

The read-only login cannot change data, but it can read it. Ask Claude to **switch off the `backup_reader` login on
LIVE** and make a new one for the new PC.

## 9. Updating

Nothing to do normally. If Claude changes the backup script, run on the office PC:

```
cd C:\Shayona\shayona-inventory-managment
git pull
npm ci
```
