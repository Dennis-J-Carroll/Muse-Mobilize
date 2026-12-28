# MM-beta Hosting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Host one private, login-protected Muse copy per invited writer, with backups and a tested setup.

**Architecture:** One Docker image runs the existing trial mode. A Node command, `deploy/beta/beta.mjs`, keeps a writer registry and generates the Docker Compose file and Cloudflare tunnel config from it. Each writer has a separate container, network, and mounted disk image. Muse publishes no port.

**Tech Stack:** Node 22, Express, Docker Compose, cloudflared, restic, systemd, `node:test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-28-mm-beta-hosting-design.md`

**Not in this plan:** the website page. It lives in `djc_digital_universe` and gets its own plan and pull request.

## Global Constraints

- Node 22. No new npm dependencies.
- `MUSE_TRIAL=1`, `MUSE_TRIAL_SETUP=0`, `MUSE_HOST=0.0.0.0`, `MUSE_PORT=5178` in every copy.
- Each copy's `settings.json`: `{"defaultProvider":"google","googleModel":"<configured model>"}`.
- No writer container publishes a port. Every route requires an `audTag`.
- Writer disk: 10 GB, fully allocated. Every restore reserves its size + 2 GiB + 512 MiB free, so the design's original 5 GB was too small.
- Web restore limit: 100,000,000 bytes. Backups: 14 daily, 8 weekly.
- Secrets live only in root-owned mode-0600 files under `/etc/muse-beta/`. Never in git, images, the registry, or command output.
- Writer names match `^[a-z][a-z0-9-]{1,30}$`; reserved: `www`, `mail`, `beta`, `api`, `admin`, `cloudflared`.
- With beta variables unset, everyday local Muse behaves exactly as before.
- Buying, publishing, inviting, and deleting each need Dennis's OK at the time.

## Review Focus

1. Server reboots and a writer's disk does not mount: that copy must refuse to start, not show an empty Muse. (Task 3)
2. A nightly backup fails halfway: the stopped copy must start again and Dennis must hear about it. (Task 5)
3. A removed writer asks for deletion: their old backups must go too; retention alone never expires them. (Task 5)
4. `add` fails partway or is run twice: other writers stay online and rerunning finishes or refuses clearly. (Task 4)
5. The Docker build picks up `.muse-local/`, which can hold real keys: it must be excluded. (Task 3)

## File Structure

| File | Responsibility |
|---|---|
| `server/src/beta.ts` | Reads beta variables; Vortex availability; restore limit |
| `Dockerfile`, `.dockerignore` | Shared image; allowlisted build context |
| `deploy/beta/lib.mjs` | Pure functions: validation and generated files |
| `deploy/beta/ops.mjs` | Operations, with command running injected for tests |
| `deploy/beta/beta.mjs` | Command-line entry point |
| `deploy/beta/test/` | Unit tests and the Docker isolation test |
| `deploy/beta/systemd/` | Nightly backup service and timer |
| `deploy/beta/README.md` | Plain-language runbook |

Server layout: `/srv/muse-beta/{beta.json,writers.json,compose.yml,tunnel.yml,disks/<name>.img,writers/<name>/data/{config,projects}}` and `/etc/muse-beta/{gemini.env,restic.env,tunnel.json}`.

---

### Task 1: Land the archive upload fixes

**Files:** `server/src/archive-jobs.ts`, `server/test/archive-jobs.test.ts`, already changed but uncommitted in the `app-interface-codebase-review-b225a2` worktree on `claude/fix-upload-idle-timer`.

- [ ] **Step 1:** Review that diff; confirm it only covers the upload idle timer and cancel cleanup.
- [ ] **Step 2:** There, run `npm run typecheck && npm test`. Expected: no failures.
- [ ] **Step 3:** Commit `fix(archive): stop idle timer and cancel races mislabelling uploads`, then ask Dennis before pushing and opening its pull request.
- [ ] **Step 4:** After it merges, merge `origin/main` into this branch and rerun Step 2 here.

### Task 2: Beta settings, wording, and restore limit

**Files:**
- Create: `server/src/beta.ts`
- Modify: `server/src/settings.ts` (`redact`), `server/src/archive-routes.ts` (`POST /api/backup-imports`), `server/src/index.ts` (Vortex editor route), `web/src/types.ts` (`SettingsView`), `web/src/components/SettingsModal.tsx`, `web/src/panes/ReferencesPane.tsx`
- Test: `server/test/beta.test.ts`, `server/test/trial-http.test.ts`, `e2e/beta.spec.ts`

**Interfaces — produces:**
```ts
export interface BetaInfo { feedbackUrl?: string; privacyUrl?: string }
export function betaInfo(env?: NodeJS.ProcessEnv): BetaInfo | null;      // null unless MUSE_BETA === '1'
export function vortexEditorPath(env?: NodeJS.ProcessEnv): string;       // moved from index.ts, same default
export function vortexEditorAvailable(env?: NodeJS.ProcessEnv): boolean;
export function maxRestoreBytes(env?: NodeJS.ProcessEnv): number | null; // MUSE_MAX_RESTORE_BYTES
// SettingsView gains: beta?: BetaInfo; vortexEditor?: boolean
```

- [ ] **Step 1: Write failing tests** in `server/test/beta.test.ts`:
```ts
assert.equal(betaInfo({}), null);
assert.deepEqual(betaInfo({ MUSE_BETA: '1', MUSE_FEEDBACK_URL: 'https://x.test/f', MUSE_PRIVACY_URL: 'javascript:alert(1)' }), { feedbackUrl: 'https://x.test/f' });
assert.equal(vortexEditorAvailable({ MUSE_VORTEX_HTML_PATH: '/nope.html' }), false);
assert.equal(maxRestoreBytes({}), null);
assert.equal(maxRestoreBytes({ MUSE_MAX_RESTORE_BYTES: '100000000' }), 100_000_000);
assert.throws(() => maxRestoreBytes({ MUSE_MAX_RESTORE_BYTES: 'lots' }), /MUSE_MAX_RESTORE_BYTES/);
```
  Extend `trial-http.test.ts`: set `MUSE_MAX_RESTORE_BYTES=100000000`; a declared import of `100_000_001` returns 413 with code `RESTORE_TOO_LARGE_FOR_WEB`; `settings.vortexEditor` is a boolean.
- [ ] **Step 2:** Run `npm -w server run test`. Expected: new tests fail because `beta.js` is missing.
- [ ] **Step 3:** Implement `beta.ts`. Accept only `https:` links. `redact` adds both fields. The import route checks the declared size before `createImport` and throws `BackupError(413, …)` with: `This backup is over 100 MB, too large to restore through the web link. Ask your host to restore it for you.` The existing backup screen already shows server errors before uploading.
- [ ] **Step 4:** In the interface, when `settings.beta` is present, title the panel `MM-beta` with: `This is your private copy of Muse. Your host manages the AI connection. Asking Muse for help sends the relevant story text to Google.` Show **Send feedback** and **Privacy** links when set. Hide **Edit in Vortex** only when `vortexEditor === false`.
- [ ] **Step 5:** `e2e/beta.spec.ts` alters the `/api/settings` response: assert the `MM-beta` heading, both links, and no Vortex link; assert that an unaltered response still shows normal Settings.
- [ ] **Step 6:** Run `npm run typecheck && npm test && npx playwright test e2e/beta.spec.ts e2e/references.spec.ts e2e/project-backups.spec.ts`. Expected: all pass.
- [ ] **Step 7:** Commit `feat(beta): add beta wording, links, and web restore limit`.

### Task 3: Image, generated files, and isolation test

**Files:**
- Create: `Dockerfile`, `.dockerignore`, `deploy/beta/lib.mjs`, `deploy/beta/test/lib.test.mjs`, `deploy/beta/test/isolation.test.mjs`
- Modify: `package.json`, `.github/workflows/ci.yml`

**Interfaces — produces:**
```js
// Writer: { name, email, aud, image, removed?: ISODate }
// Beta:   { domain, team, tunnelId, googleModel, feedbackUrl, privacyUrl, root }
validateWriter(writer, existing)   // throws Error; returns normalized Writer
renderCompose(beta, writers)       // string; JSON is valid YAML, so no YAML dependency
renderTunnel(beta, writers)        // string, same approach
loginLocation(beta, status, location) // true only for a 302 to https://<team>.cloudflareaccess.com/
```

- [ ] **Step 1: Write failing `lib.test.mjs`** asserting:
  - `Sam`, `a`, `-x`, `../x`, `www`, and a duplicate name throw; `sam` passes.
  - A bad email, or an `aud` that is not 64 hex characters or is already used, throws.
  - In parsed compose for `sam` and `ada`: no service has `ports`; `sam` joins only `net-sam`; `cloudflared` joins both networks; removed writers are absent.
  - Each writer service has `init: true`, `restart: unless-stopped`, `cap_drop: ['ALL']`, `security_opt: ['no-new-privileges:true']`, a memory limit, and rotated logs.
  - Each data mount is a bind of `writers/<name>/data` with `create_host_path: false`. That folder exists only inside the mounted disk, so an unmounted disk stops the container from starting.
  - Each tunnel route has `access: { required: true, teamName: 'team', audTag: [aud] }`; the last rule is `http_status:404`.
  - `loginLocation` is false for status 200 and for `https://team.cloudflareaccess.com.evil.test/`.
- [ ] **Step 2:** Add the script `"test:beta": "node --test deploy/beta/test/lib.test.mjs deploy/beta/test/ops.test.mjs"` (the second file arrives in Task 4). Run `node --test deploy/beta/test/lib.test.mjs`. Expected: fail, module missing.
- [ ] **Step 3:** Implement `lib.mjs`. Rerun. Expected: pass.
- [ ] **Step 4:** Write `.dockerignore` as an allowlist: ignore `*`, then allow `package.json`, `package-lock.json`, `server`, `web`, `shared`, `scripts`; ignore nested `node_modules` and `dist`. Write a Node 22 `Dockerfile`: `npm ci`, `npm run build`, user `node`, health check on `/api/health`, command `node --import tsx server/src/index.ts`.
- [ ] **Step 5: Write `isolation.test.mjs`** using the real generated compose without cloudflared, temporary data folders, and `defaultProvider: "mock"`. Use `docker compose exec` with `fetch` to assert:
  - Both copies are healthy and `docker compose ps` shows no published ports.
  - From `sam`, requests to `ada`'s name and to its container IP both fail.
  - A project created in `sam` is absent from `ada` and survives a restart.
  - A write with `Origin: https://sam.example.test` and matching `Host` succeeds; a different `Origin` returns 403.
  - With `data` missing, the container does not start.
  - The image contains no `.muse-local`, `.git`, or `settings.json`.
  - Always clean up its own containers, networks, and folders.
- [ ] **Step 6:** Run `docker build -t muse-beta:test . && node --test deploy/beta/test/isolation.test.mjs`. Expected: all pass. Add a CI job that runs the same command and `npm run test:beta`.
- [ ] **Step 7:** Commit `feat(beta): add image and isolated per-writer deployment`.

### Task 4: Add, remove, and update writers

**Files:** Create `deploy/beta/ops.mjs`, `deploy/beta/beta.mjs`, `deploy/beta/test/ops.test.mjs`

**Interfaces**
- Consumes: Task 3's `lib.mjs` functions.
- Produces: `createOps({ root, run, fetch, now, log })` with `init`, `add`, `remove`, `update`, and `sync`. `run(command, args, options)` never uses a shell. Commands: `beta init`, `beta add <name> --email <e> --aud <tag>`, `beta remove <name>`, `beta update <name|--all> --image <tag>`, `beta status`.

- [ ] **Step 1: Write failing tests** with a temporary root and recorded fake commands:
  - `add` order: validate, allocate and format the disk, mount, create `data/config` and `data/projects` owned by uid 1000, write `settings.json`, save the registry, generate files, start the container, wait until healthy, reload the tunnel, check the address.
  - If the address check sees 200 or any non-login response, `add` removes the route, exits nonzero, and prints no invite link.
  - If formatting fails, the registry and `ada`'s container are unchanged.
  - Rerunning `add sam` after a partial failure keeps an existing disk image and never formats it again. Rerunning after success refuses.
  - `remove sam` drops the route before stopping the container and keeps the disk image.
  - `update --all` refuses unless Dennis's copy, named by `hostWriter` in `beta.json`, already runs that image. An unhealthy update restores the previous image tag.
- [ ] **Step 2:** Run `npm run test:beta`. Expected: fail, `ops.mjs` missing.
- [ ] **Step 3:** Implement. Use `fallocate`, `mkfs.ext4`, and an `/etc/fstab` entry with `loop,nofail`. Write the registry through a temporary file and rename. Take a lock so two commands cannot overlap. `remove` and `update` call `backup(name)` from Task 5 when it exists; until then they stop with `Backups are not configured.`
- [ ] **Step 4:** Rerun. Expected: pass. Commit `feat(beta): add writer management commands`.

### Task 5: Backup, restore, and deletion

**Files:** Modify `deploy/beta/ops.mjs`, `beta.mjs`, `test/ops.test.mjs`. Create `deploy/beta/systemd/muse-beta-backup.{service,timer}`

**Interfaces — produces:** `backup(name | '--all')`, `restore(name, snapshot = 'latest')`, `importArchive(name, zipPath)`, `destroy(name, { confirm })`

- [ ] **Step 1: Write failing tests:**
  - Per writer: stop, `restic backup --tag writer:sam` excluding `data/config/archive-jobs`, start. If restic fails, start still runs, the other writers are still backed up, and the exit code is nonzero.
  - Afterwards: `restic forget --group-by tags --keep-daily 14 --keep-weekly 8 --prune`.
  - The alert address is pinged only when every writer succeeded, so a missed ping also catches a dead server.
  - `restore` refuses a non-empty `data/projects` unless a fresh backup succeeded first.
  - `destroy` requires `--confirm sam`, refuses active writers, and removes the disk and every `writer:sam` snapshot, leaving `ada`'s.
- [ ] **Step 2:** Run `npm run test:beta`. Expected: new tests fail.
- [ ] **Step 3:** Implement. Check the installed restic version's option for removing a tag's last snapshots. For `importArchive`, stop the writer's copy, run a temporary container on the same data with no restore limit and a port on `127.0.0.1` only, use the normal archive import requests, then always stop it and restart the writer's copy.
- [ ] **Step 4:** Add an opt-in test, `MUSE_RESTIC_TEST=1`, that uses real restic with a local repository: back up, change a chapter, restore, compare bytes, destroy, and confirm no snapshots remain for that writer.
- [ ] **Step 5:** Run both. Expected: pass. Commit `feat(beta): add backups, restore, and deletion`.

### Task 6: Runbook

**Files:** Create `deploy/beta/README.md`. Modify `README.md` and `docs/sharing-trial.md` with one link each.

- [ ] **Step 1:** Write it for someone new to servers, in this order: domain on Cloudflare; server; Docker, cloudflared, and restic; tunnel; Gemini credits, paid key, and $10 cap with auto top-up off; secret files; `beta init`; adding a writer (login application **first**, copy its audience tag, `beta add`, then the DNS record); updates; removal; restoring; emergency stop; replacing the key.
- [ ] **Step 2:** Include invite text covering 18+, host access, Google, Cloudflare, browser drafts, and backups, plus a short privacy notice.
- [ ] **Step 3:** Check every command against `beta --help`. Run `npm run typecheck && npm test && npm run test:beta && npm run build`, the isolation test, and the full `npm run test:browser`. Expected: all pass.
- [ ] **Step 4:** Commit `docs(beta): add hosting runbook`. Ask Dennis before pushing and opening the pull request.

### Task 7: Go live with Dennis

Needs Dennis's domain, server, backup storage, Cloudflare account, and Gemini key. Dennis enters every secret.

- [ ] **Step 1:** Follow the runbook on the server and record any wrong or missing step.
- [ ] **Step 2:** Add Dennis's copy and a second test copy with a different email.
- [ ] **Step 3:** Run all nine "Ready to invite when" checks from the spec and record results in `docs/mm-beta-acceptance.md`, without personal details. Include a reboot, a full disk, a real Gemini reply, restores on both sides of 100 MB, and a restore onto a clean machine.
- [ ] **Step 4:** Measure memory with five copies and set the server size and memory limit from it.
- [ ] **Step 5:** Fix failures before inviting. Then, with Dennis's OK, invite one writer for a week, and then the rest.
