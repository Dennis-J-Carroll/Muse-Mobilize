# Host MM-beta

Give each invited writer their own private copy of Muse at an address like `https://sam.example.com`.
Built for up to about 10 people you know, not open signup.

Replace `example.com`, `sam`, and the version numbers with your own. Commands run **on the server** unless a step
says otherwise.

## What you need

| Thing | Notes |
|---|---|
| A domain | Its DNS must be managed by Cloudflare. |
| A Cloudflare account | With Zero Trust turned on. |
| A Linux server | Ubuntu or Debian. Allow 10 GB of disk per writer, plus 20 GB. The spare room is needed to restore a backup. Start with 1 GB of memory per writer, then measure. |
| Backup storage | Somewhere other than the server. Anything [restic supports](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html). |
| A Gemini API key | See step 2. |

Also keep a **recovery note** in a password manager, not on the server. Steps 3 and 4 say what goes in it. If the
server is lost, it is the only way back to everyone's writing.

Never paste a key or password into chat, email, or git.

## Set up once

### 1. Prepare the server

In the provider's firewall, allow incoming SSH only. Muse needs no other open port.

Install [Docker Engine with Compose](https://docs.docker.com/engine/install/), Node 22, git, and restic. Then:

```bash
sudo git clone https://github.com/Dennis-J-Carroll/Muse-Mobilize.git /opt/muse-mobilize
```
```bash
sudo ln -s /opt/muse-mobilize/deploy/beta/beta.mjs /usr/local/bin/beta
```
```bash
sudo mkdir -p -m 700 /etc/muse-beta
```

### 2. Set up Gemini

1. In Google AI Studio, make a separate project for MM-beta.
2. If you have Google AI Pro, [claim the monthly credits](https://aistudio.google.com/learn/claim-google-ai-plan-credits-in-ai-studio). This needs a small prepaid deposit.
3. Check that the project is on the **paid** tier. On the free tier, Google may use writers' text and people may review it.
4. Set a monthly spend cap ($10 suggested) and turn automatic top-up off. Caps can lag by about 10 minutes.
5. Read the [API terms](https://aistudio.google.com/docs/terms). Invited writers must be 18 or older.
6. Make a key and put it in a file only root can read:

```bash
sudo install -m 600 /dev/null /etc/muse-beta/gemini.env
```
```bash
sudo nano /etc/muse-beta/gemini.env
```

The file has one line: `GEMINI_API_KEY=your-key`

### 3. Set up backups

Create `/etc/muse-beta/restic.env` the same way. It holds plain `NAME=value` lines without quotes:

```text
RESTIC_REPOSITORY=your-storage-address
RESTIC_PASSWORD=a-long-random-password
```

Add any access keys your storage needs. **Copy this whole file into your recovery note.** Without the password, no
backup can be opened. Then create the backup store:

```bash
sudo beta init-backups
```

For alerts, make a check at a service such as Healthchecks.io that expects one ping a day. It emails you when a ping
is missing, so it catches failed backups and a dead server.

### 4. Create the tunnel

On your own computer, install [cloudflared](https://developers.cloudflare.com/tunnel/downloads/), then:

```bash
cloudflared tunnel login
```
```bash
cloudflared tunnel create muse-beta
```

The second command prints the tunnel's ID and the location of a credentials file. **Copy the ID and the file's
contents into your recovery note.** On the server, open a root-only file and paste the contents in:

```bash
sudo install -m 600 /dev/null /etc/muse-beta/tunnel.json
```
```bash
sudo nano /etc/muse-beta/tunnel.json
```

Then delete the credentials file from your computer.

In Cloudflare Zero Trust, turn on **One-time PIN** as a login method, and note your team name: the first part of
`<team>.cloudflareaccess.com`.

### 5. Set up MM-beta

`--host-writer` is the name of your own copy, which always gets updates first.

```bash
sudo beta init --domain example.com --team YOUR-TEAM --tunnel TUNNEL-ID --host-writer dennis --feedback https://your-form --privacy https://your-privacy-page --alert https://your-alert-address
```
```bash
sudo beta build 0.1.0
```
```bash
sudo cp /opt/muse-mobilize/deploy/beta/systemd/* /etc/systemd/system/
```
```bash
sudo systemctl daemon-reload
```
```bash
sudo systemctl enable muse-beta.service
```
```bash
sudo systemctl enable --now muse-beta-backup.timer
```

## Add a writer

Start with your own copy. **Keep this order**, so the address is protected before anything is behind it.

1. **Login.** In Zero Trust, add a self-hosted Access application for `sam.example.com`. Add one policy: Allow, with
   only Sam's email. Allow One-time PIN. Never reuse an application for two writers.
2. **Tag.** Copy the application's **Audience (AUD) tag**, a 64-character code.
3. **Address.** In the domain's DNS, add a proxied CNAME record: name `sam`, target `TUNNEL-ID.cfargotunnel.com`.
4. **Copy.**

```bash
sudo beta add sam --email sam@mail.com --aud THE-TAG --image muse-beta:0.1.0
```

It prints **Ready** after confirming that the tunnel is connected and strangers get the login page. If it fails, the
address is closed. Fix the cause and run the same command again; nothing is wiped.

It cannot check the sign-in itself. Before inviting anyone, sign in to **your own copy** in a private window, and check
that a different email is refused. If a writer gets an error after signing in, the AUD tag is probably wrong. Adding, removing, or updating the tunnel interrupts everyone for a few seconds.

### Invitation text

> You're invited to try MM-beta, an early version of Muse-Mobilize, at https://sam.example.com. Sign in with this
> email address and the code you receive.
>
> Before you start:
> - It's a beta for people 18 and older. Things may break, so download a backup from **Backups** now and then.
> - This copy is only yours, but I run the server and can technically read its files and backups.
> - When you ask Muse for AI help, the relevant story text is sent to Google. Traffic passes through Cloudflare.
> - Unsaved drafts can stay in your browser, so avoid shared computers.
> - AI help has a shared monthly limit. Writing and saving still work if it runs out.
> - Tell me anytime if you want your files and backups deleted.

### Privacy notice

> MM-beta is run by [name], reachable at [contact]. It stores your email address, your writing, and files you upload.
> The host can access these to run and repair the service, and doesn't share or sell them. AI requests send the
> relevant text to Google's paid Gemini API, which keeps it for a limited time to detect abuse. Cloudflare handles
> sign-in and web traffic. Encrypted backups are kept as up to 14 daily and 8 weekly copies,
> and copies saved before a restore are kept longer. If you leave, your files and
> backups stay until you ask for deletion or the host erases them. Your email can remain in backups of the writer
> list until those expire.

## Look after it

| Task | Command |
|---|---|
| See every copy | `sudo beta status` |
| Back up now | `sudo beta backup --all` |
| Start everything, or fix a copy left off | `sudo beta up` |
| Change a setting | `sudo beta set --feedback https://new-form`, then `sudo beta up` |
| Stop everything, in an emergency | `sudo docker compose -f /srv/muse-beta/compose.yml stop` |
| Read one copy's messages | `sudo docker compose -f /srv/muse-beta/compose.yml logs sam` |

Backups run nightly at 04:30 server time. Each copy is offline during its own backup. The first backup
takes longest. If you press Ctrl-C during any command, wait for it to finish safely.

**Update.** Download the new code, build it with a new version, update your copy, and try it. Then update everyone:

```bash
sudo git -C /opt/muse-mobilize pull
```
```bash
sudo beta build 0.1.1
```
```bash
sudo beta update dennis --image muse-beta:0.1.1
```
```bash
sudo beta update --all --image muse-beta:0.1.1
```

Each copy is backed up first and returns to its earlier version if the new one doesn't start. Keep the previous image.
If a copy is broken, these commands still work on it.

**Replace the Gemini key.** Edit `/etc/muse-beta/gemini.env`, run `sudo beta up`, then delete the old key in AI Studio.

## Restore writing

- **Undo damage to a writer's files.** This replaces all their files with the latest backup, after saving the current
  ones. The copy is offline until it finishes. If the restored copy doesn't start, the current files are put back.
  This also works if the writer's disk is damaged: the old disk is kept aside, and the command says where.

```bash
sudo beta restore sam
```

  If the damage is older than the latest backup, list the backups and choose one. Those marked "saved before a restore"
  are never chosen for you.

```bash
sudo beta snapshots sam
```
```bash
sudo beta restore sam --snapshot ID
```

- **Restore a writer's own backup file over 100 MB.** The web link can't take it. Copy it to the server, then run the
  command below. It adds a separate project and changes nothing else.

```bash
sudo beta import sam /path/to/file.muse-backup.zip
```

### Replace a lost server

Make sure the old server is off. Then, on the new one:

1. Do steps 1 and 2 again.
2. Recreate `restic.env` and `tunnel.json` in `/etc/muse-beta` from your recovery note. Don't run `init-backups`.
3. Bring back the settings and writer list. This prints the exact commands to run next: build the versions in use,
   restore each writer, then start everything.

```bash
sudo beta recover
```

4. Run the four `systemd` commands from step 5.

If `tunnel.json` is lost, create a new tunnel as in step 4 and point each writer's DNS record at it. Then run this
before `sudo beta up`:

```bash
sudo beta set --tunnel NEW-TUNNEL-ID
```

### Rehearse before inviting anyone

These commands are tested with stand-ins for disks and Cloudflare, so prove them on your real server first. Using your
own copy, with a few pages in it:

1. Add your copy, sign in, and restart the server. Your pages should come back by themselves.
2. Run `sudo beta backup --all`, change a page, and restore. The earlier page should return.
3. Start another restore and press Ctrl-C partway. Your current pages should still be there.
4. Add a second test writer, then remove and destroy them. Your copy should be unaffected.
5. Follow "Replace a lost server" on a temporary server, up to the restore commands. Don't run `beta up` there while
   the first server is on.

Repeat step 2 every few months.

## Remove a writer

```bash
sudo beta remove sam
```

This closes the address, takes a final backup, and keeps the files. If the final backup can't be made, the command
says how to continue without it. Then delete the DNS record and Access application.

To **permanently erase** their files and every backup, which cannot be undone:

```bash
sudo beta destroy sam --confirm sam
```
