# Production release (routine)

Updated 15 Dec 2026 (audit OPS-01). The first release of 18 Nov 2026 is kept for history in
[2026-11-18-first-release.md](2026-11-18-first-release.md) — do not follow it, its database names are old.

**Nothing in this runbook starts without the owner's explicit approval** ("release to live", "push to main").
Approval for one release does not cover the next.

## Databases — check before every command

| | LIVE | TEST |
|---|---|---|
| Neon | project green-brook-45938907, endpoint **`ep-fancy-feather-biuadaj5`** | endpoint **`ep-royal-tooth-b3ub6jie`** (old production) |
| Env file | `.env.neon` | `.env.local` |
| Used by | Vercel **Production** only | local `next dev`, tests, Vercel Preview + Development |

Every database script prints the endpoint it touches; writes need `--confirm <endpoint>`. If the printed endpoint is
not the one you meant, stop.

## 1. Decide what goes live

1. `git fetch` — other sessions may have released or committed minutes ago.
2. List what development has that main does not: `git log --oneline origin/main..development` and
   `git cherry origin/main development` (`+` = not on main yet).
3. Ask the owner whether other sessions' unreleased commits go too. Uncommitted work in the shared working copy
   never goes unless the owner says so.
4. Note every new file in `db/migrations/` in that range — those are the migrations this release needs.

## 2. Build and test in a separate worktree (never in the shared working copy)

```bash
git worktree add D:/Projects/shayona-release-<date> origin/main      # on D:, not a C: scratchpad
cd D:/Projects/shayona-release-<date>
git merge --no-ff development        # or cherry-pick the approved commits
# node_modules: junction to the main folder (PowerShell: New-Item -ItemType Junction -Path node_modules -Target D:/Projects/shayona-inventory-managment/node_modules)
npm run typecheck
npm test
TEST_DB_ENV_FILE=D:/Projects/shayona-inventory-managment/.env.local npm run test:db
BETTER_AUTH_SECRET=placeholder DATABASE_URL=postgres://x npx next build --webpack   # placeholders only; never copy real env
```

All must pass. If main and development were joined by cherry-picks before, a plain merge can conflict — resolve by
taking development's tree for the approved commits (see the owner's earlier releases in git history).

## 3. Database first (only when the release has migrations)

Migrations are written to be additive, so the running site keeps working when they are applied before the code.
If a migration is NOT backward compatible (renames or drops something the live code uses), stop and plan a short
maintenance window with the owner instead.

```bash
# a) TEST first
npm run db:migrate -- --env-file .env.local --to <NNNN> --confirm ep-royal-tooth-b3ub6jie
# b) LIVE: backup, then migrate up to exactly the released version
npm run db:backup  -- --env-file .env.neon        # keep the printed folder
npm run db:migrate -- --env-file .env.neon --to <NNNN> --confirm ep-fancy-feather-biuadaj5
```

Always pass `--to`: the shared working copy may hold other sessions' unfinished migrations.

## 4. Release check — LIVE must have every migration of the released code (audit OPS-03)

From the **release worktree** (only released migration files exist there):

```bash
npx tsx scripts/db/migrate.ts status --env-file D:/Projects/shayona-inventory-managment/.env.neon --fail-if-pending
```

It prints `All migrations applied.` and exits 0, or names what is missing and exits 2. **Exit 2 = do not push.**
(In the main folder the same check is `npm run db:check-live`, but there it also counts unreleased migrations of
other sessions.) Reason: on 15 Dec 2026 a release went out without migration 0041 on LIVE.

## 5. Deploy

```bash
git push origin development
git push origin HEAD:main          # from the release worktree
```

Vercel builds main → https://shayona-footwear.vercel.app, Ready in about 1–1.5 minutes (`npx vercel ls` from the
linked folder shows the state).

## 6. Smoke test on LIVE (read-only checks)

- Sign in with Google; Home opens.
- Orders: the salesman list and the biller queue load; open one order.
- The screens the release changed load and behave as described in the commit messages.
- Run the step-4 check once more.

Do not create test orders, bills or payments on LIVE.

## 7. Clean up

```bash
cmd /c rmdir D:\Projects\shayona-release-<date>\node_modules      # remove the junction FIRST
git worktree remove --force D:/Projects/shayona-release-<date>
```

Windows Defender may lock `tools/whatsapp-sender/install-startup.ps1`; a leftover folder is harmless.

## Rollback

- **Code:** in Vercel → Deployments, promote the previous Production deployment (instant), or `npx vercel rollback`.
  Then revert the commits on main in git so the next release does not bring them back.
- **Database:** most migrations have a `.down.sql` next to them — run it only after reading it and with the owner's
  approval. Otherwise restore from the step-3 backup (`npm run db:restore -- --env-file .env.neon --from <folder>
  --confirm ep-fancy-feather-biuadaj5`; ledger tables also need `--allow-ledger`, and `--tables a,b` limits it to
  the tables the migration touched) or Neon's point-in-time restore. A restore loses everything written after
  the backup: export new orders/bills/payments first.

## Afterwards

Update TESTING_STATUS.md (regression row) and TECHNICAL_ROADMAP.md (what is now live), and the memory notes.
