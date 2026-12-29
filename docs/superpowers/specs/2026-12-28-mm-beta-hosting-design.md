# MM-beta hosting: one private Muse per writer

Date: 2026-12-28. Status: approved by Dennis on 2026-12-28. Nothing here is built, bought, or published yet.

## Intent

Let a few invited writers use Muse-Mobilize through a web link, with nothing to install and no way to
see each other's work. Dennis has not said what he wants to learn from the beta. Assumption: whether real
writers can use Muse on real projects, and what gets in their way.

**Goals**
- 3 to 5 invited writers, each with a stable private link and an email login.
- One writer can never open another writer's copy or projects.
- Writing survives restarts, updates, and loss of the server.
- AI cost has a ceiling that Dennis sets.

**Non-goals:** open signup, payments, shared projects, one login for several workspaces, high availability.

**Failure even if it runs:** lost writing, one writer seeing another's story, a surprise AI bill, or
writers not knowing who can read their work.

## Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (picked by Dennis)** | One Muse copy per writer | Little app code and strong separation. Manual work per writer, so it suits about 10 or fewer. |
| B | One shared Muse with accounts | Suits open signup. Needs per-user handling of projects, undo history, archive jobs, settings and AI limits. |
| C | Existing trial from Dennis's computer | Works today, but one shared folder and a link that changes on restart. |

## How it fits together

```
Writer's browser
  -> https://sam.<domain>          Cloudflare Access: only Sam's email gets in
  -> Cloudflare Tunnel             checks the login token again before forwarding
  -> container "sam"               Muse in trial mode, no public port
  -> Sam's own fixed-size disk     projects + config
  -> nightly encrypted backup      stored away from the server
```

- **Server:** one Linux server running Docker Compose. Muse has no public ports; the tunnel dials out.
- **App:** one image for all writers, running the existing trial mode (`MUSE_TRIAL=1`,
  `MUSE_TRIAL_SETUP=0`) with the built web interface. Runs as a non-root user.
- **Settings each copy needs:** `MUSE_TRIAL_ROOT` and `MUSE_CONFIG_DIR` on the writer's disk (trial mode
  refuses to start without them), `MUSE_WEB_DIR` for the interface, and `MUSE_HOST=0.0.0.0` so the tunnel can
  reach it inside its private network. `add-writer` also writes a `settings.json` with
  `defaultProvider: "google"` and `googleModel`. The key alone is not enough: without this, the copy uses the
  offline Mock provider, and writers cannot change it.
- **Separation:** each writer has their own container, disk, and Docker network. Only the tunnel joins
  every network, so one copy cannot reach another.
- **Login:** one Access application per hostname, allowing that writer's email with a one-time PIN. The
  tunnel route also sets `access.required`, `teamName`, and that application's `audTag`, so a token
  for one writer's copy is rejected by another's. A route without an `audTag` must not be generated.
- **Disk:** each writer gets a fixed-size 10 GB filesystem (raised from 5 GB during planning: Muse needs about
  2.5 GB free for any restore). One writer cannot fill the server, and Muse's
  archive code already checks free space on the disk it writes to.
- **Upload size:** Cloudflare's Free and Pro plans [reject requests over 100 MB](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/).
  Muse accepts restores up to about 2 GB, sent as one request, so larger ones fail through the web link.
  For the beta, Dennis restores those on the server. Splitting uploads into parts can come later.
- **Domain:** required. Keep writer addresses one level deep (`sam.<domain>`). `algebraic-flow.vercel.app` cannot hold these subdomains. Plan on the
  domain's DNS being managed by Cloudflare; confirm this at setup.

## AI: using Google Pro

The Google AI Pro subscription does not itself power Muse. It includes **$10 a month in Gemini API credits**,
which can. Dennis claims them in AI Studio from the main subscriber's personal Gmail account.

- It needs a prepaid deposit, usually $5. After the credits run out, use draws on the prepaid balance.
- Use a separate Google project and key for MM-beta, with a monthly project spend cap. Suggested: $10.
  Caps lag by about 10 minutes, so a small overrun is possible. Leave automatic top-up off.
- Use the **paid** API tier only. On the unpaid tier Google may use prompts to improve products, and human
  reviewers may read them. Paid-tier prompts are not used that way but are logged for a limited time for
  abuse detection.
- Google's terms require users to be 18 or older, so invites are adults only. They also describe the API as
  for professional or business use, not consumer use. Dennis should read them before inviting anyone.
- Muse already supports Gemini. Each copy receives `GEMINI_API_KEY` from one root-only file on the server,
  so replacing the key is one edit and a restart. The key is never sent to the browser.
- Existing per-copy limits stay: 60 calls an hour, one at a time, 2,000 output tokens a call. The spend cap
  is shared, so one heavy writer can use it up. Writing still works when AI stops.

Source pages: [plan credits](https://aistudio.google.com/docs/google-ai-plans),
[claiming credits](https://aistudio.google.com/learn/claim-google-ai-plan-credits-in-ai-studio),
[API terms](https://aistudio.google.com/docs/terms),
[tunnel access settings](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/origin-parameters/).

## Changes in this repository

1. `Dockerfile`, plus a `deploy/beta/` folder with the Compose setup, scripts, and a plain-language runbook.
2. `add-writer`: creates the disk, container, and route. It prints the invite link only after checking that
   the address shows the login page to a stranger. The Access application is created by hand first,
   which avoids keeping a powerful Cloudflare token on the server.
3. `remove-writer`: closes access first, takes a final backup, and keeps the data. Deletion is separate and
   asks for confirmation.
4. `backup` and `restore`.
5. App: replace the "Trial connection" wording with MM-beta wording, add Feedback and Privacy links, and
   hide **Edit in Vortex** when the server has no Vortex editor, since that link would fail. In the beta,
   refuse a restore file over 100 MB before uploading, with a message to contact the host.

**Land first:** the archive upload and cancel fixes tested on 2026-12-22 are still uncommitted in the
`app-interface-codebase-review-b225a2` worktree (`claude/fix-upload-idle-timer`). They affect backup uploads,
which writers will rely on.

## Changes on the website

A separate pull request in `djc_digital_universe` adds an MM-beta page: what Muse is, screenshots, what beta
means, a **Request an invite** link to a Google Form Dennis owns, and a privacy section. Writer links are
never listed publicly.

The privacy section and invite must say:
- Dennis, as host, can technically read files on the server and in backups.
- Asking Muse for AI help sends the relevant story text to Google.
- Traffic passes through Cloudflare.
- Unsaved drafts may stay in the browser, so avoid shared computers.
- Writers can download a backup at any time and ask for deletion. Backups expire on the schedule below.

## Backups and updates

- **Nightly:** each copy stops briefly at a quiet hour so files are consistent, is copied to encrypted
  off-server storage, and restarts. Keep 14 daily and 8 weekly copies. Skip temporary archive jobs.
  A failed backup alerts Dennis. The encryption password is also kept somewhere other than the server.
- **Updates:** images carry a version. Back up, update Dennis's own copy, check it, then update writers.
  Rolling back uses the previous image; if the project format changed, it also needs that backup.

## Ready to invite when

1. A stranger gets the login page, not Muse, on every address, and the server exposes no Muse port.
2. Writer A's email is refused at writer B's address, and A's valid token is refused by B's route.
3. From inside A's container, B's container is unreachable.
4. Two test copies hold different projects, undo history, and AI counters.
5. Creating, saving, and uploading work through the real address. This matters because trial mode rejects
   requests whose `Origin` and `Host` differ. A restore just under 100 MB succeeds; a larger one gets the
   clear message, and the server-side restore works for it.
6. Writing survives a restart, an image update, and a restore onto a clean server.
7. A full disk in A leaves B working.
8. A real Gemini reply arrives in a writer's copy. With AI unavailable, writing and saving still work and the message is clear.
9. Memory is measured with five copies running, and the server is sized from that.

Dennis's own copy goes first, then one trusted writer for a week, then the rest.

## What Dennis provides

- A domain, a server account, off-server backup storage, and a Cloudflare account.
- The Gemini key, claimed credits, and spend cap. Keys go straight onto the server, never into chat or git.
- The Google Form and the writers' email addresses.

Each purchase, publish step, and invitation needs his OK at the time.

## Calls made here, open to correction

10 GB per writer; $10 monthly AI cap; Gemini as the only provider; 14 daily and 8 weekly backups; Google Form
for requests; Access applications made by hand; names in links (a writer can choose a pen name).

## Left to the builder

Server provider and size, backup tool, script language, Gemini model, alert method, and page layout.
