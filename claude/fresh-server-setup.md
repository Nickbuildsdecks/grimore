# Fresh server setup

Use this when there is **no server and no database to keep**. It was written after the production VM,
its disk and its database were lost while the billing account was closed (December 2026): no VM, disk
or snapshot was left in either project. If a server or a database backup still exists, use
`cutover-runbook.md` instead. That runbook backs up and migrates an existing database; this one starts
an empty one.

Every step says where it happens:

- `CONSOLE`: the Google Cloud website, console.cloud.google.com, in the **Grimore** project.
- `COMPUTER`: PowerShell on your own computer, in the repository folder
  (`C:\Users\772wa\.gemini\antigravity\scratch\mtg-tournament-platform`).
- `VM`: the server, after logging in to it with `ssh` from PowerShell. The prompt changes from
  `PS C:\...>` to something like `nickgothard5@grimore:~$`.

Docker on the server is run as `sudo docker-compose …` (with a hyphen), the same way
`deploy-gcp.ps1` runs it. Use that form for every Docker command below.

---

## Part 1. Keep it from happening again first  `CONSOLE`

1. **Billing → Account management**: check that the Grimore project is listed under the reopened
   billing account. If not, link it from **Billing → My projects** (three-dot menu → **Change billing**).
2. **Billing → Payment method**: check the card on file is current. An expired card is the usual way
   an account ends up closed.
3. **Billing → Budgets & alerts → Create budget**: set a monthly amount a little above what you expect
   to pay, with email alerts at 50%, 90% and 100%. This also sends you mail about payment problems
   before resources are touched.

## Part 2. Create the server  `CONSOLE`

**Compute Engine → VM instances → Create instance.**

| Setting | Value |
| --- | --- |
| Name | `grimore` |
| Region | `us-central1` (or the region closest to most players) |
| Machine type | `e2-standard-2` (2 vCPU, 8 GB). The server builds the Docker images itself, and the rules-engine build is large. `e2-medium` (4 GB) may work and costs about half, but has not been tried. |
| Boot disk → Change | **Ubuntu**, **Ubuntu 22.04 LTS** (x86/64), **Balanced persistent disk**, **30 GB** |
| Firewall | Tick **Allow HTTP traffic** and **Allow HTTPS traffic** |

Then, before pressing **Create**:

- **Networking → Network interfaces → default → External IPv4 address → Reserve static external IP
  address**, named `grimore-ip`. A **static** address does not change when the server restarts. The
  old server's address could change, which is one reason `VM_IP` stopped matching.
- **Data protection** (or **Backups**): if offered, choose **Snapshot schedule**, daily, kept 14 days.
  If it is not offered here, Part 9 sets it up afterwards.

Press **Create**. When the server shows a green tick, note its **External IP**. That is your new
`VM_IP` for the rest of this guide.

**Check SSH is allowed:** **VPC network → Firewall** should have a rule allowing `tcp:22` from
`0.0.0.0/0`, usually called `default-allow-ssh`. If it is missing: **Create firewall rule**, name
`allow-ssh`, Targets **All instances in the network**, Source IPv4 ranges `0.0.0.0/0`, Protocols and
ports **TCP** `22`.

## Part 3. Let your computer log in  `COMPUTER` then `CONSOLE`

`deploy-gcp.ps1` logs in with an SSH key and no password, as the user named in `VM_USER`.

1. `COMPUTER` See whether you already have a key:

   ```powershell
   Get-Content $HOME\.ssh\id_ed25519.pub
   ```

   If that says the file does not exist, make one (press Enter at each question; a passphrase is
   optional):

   ```powershell
   ssh-keygen -t ed25519 -C nickgothard5
   Get-Content $HOME\.ssh\id_ed25519.pub
   ```

2. Copy the whole line it prints. It starts `ssh-ed25519` and ends with a name.
3. `CONSOLE` **VM instances → grimore → Edit → Security and access → SSH Keys → Add item**, paste the
   line, **Save**. Google creates a user on the server named after the **last word of the line**. If
   that word is not `nickgothard5`, change it to `nickgothard5` before saving, or use that word as
   `VM_USER` instead.
4. `COMPUTER` In the repository folder, open `.env` (for example `notepad .env`) and set the new
   address. Leave `VM_USER` as the name from step 3:

   ```
   VM_IP="<the new external IP>"
   ```

5. `COMPUTER` Log in to test it:

   ```powershell
   ssh nickgothard5@<the new external IP>
   ```

   Type `yes` if asked to continue connecting. Leave this window logged in for Part 4.

## Part 4. Prepare the server  `VM`

```bash
sudo apt-get update
sudo apt-get install -y docker.io docker-compose unzip
sudo systemctl enable --now docker
sudo docker-compose version
```

The last line must report version **1.28 or later**: `--profile`, used in Part 7, does not exist
before that. Ubuntu 22.04 installs 1.29.

Then create the server's own settings file. It is **not** the `.env` on your computer, and the
deploy never overwrites it:

```bash
mkdir -p ~/grimore
nano ~/grimore/.env
```

Put in these lines, with your values. Make the two secrets new, random, and long:

```
SESSION_SECRET=<64+ random characters>
POSTGRES_PASSWORD=<a new strong password>
VM_IP=<the new external IP>
APP_BASE_URL=https://grimore.gg
SOCKET_ALLOWED_ORIGINS=https://grimore.gg,https://www.grimore.gg
ADMIN_USER=<your admin username>
ADMIN_PASSWORD=<your admin password>
ADMIN_GOOGLE_EMAILS=<your Google addresses, comma-separated>
GOOGLE_CLIENT_ID=<from your computer's .env>
GEMINI_API_KEY=<from your computer's .env>
MOXFIELD_USER_AGENT=<from your computer's .env, if you have one>
TCGPLAYER_AFFILIATE_ID=xJoE0d
SMTP_URL=<smtps://user:pass@host:465, when you have a mail provider>
MAIL_FROM=Grimore <no-reply@grimore.gg>
```

Save with **Ctrl+O** and **Enter**, close with **Ctrl+X**. To make a random secret on the server:

```bash
openssl rand -hex 48
```

Notes on these settings:

- **`VM_IP`** is read by Caddy for the plain-address site block, so it belongs in this file as well as
  on your computer.
- **`SESSION_SECRET`** must be at least 32 characters; the v2 API refuses to start in production with
  a shorter one.
- **`ADMIN_USER` / `ADMIN_PASSWORD`** create the admin account on the first start of an empty
  database. Without a password, a random one is printed once in the app log.
- **`SMTP_URL`** can wait. Until it is set, password recovery answers 503 and sends nothing.
- **Google sign-in:** if `grimore.gg` stays the address, the OAuth client needs no change. If testers
  will use the raw IP, add it under **APIs & Services → Credentials → your OAuth client → Authorised
  JavaScript origins**.

## Part 5. Point the domain at the new server  wherever `grimore.gg` is registered

At the domain registrar (or DNS provider), set the **A** records for `grimore.gg` and `www.grimore.gg`
to the new external IP, and remove any record pointing at `136.65.140.33`.

`COMPUTER` Check it (it can take minutes, occasionally hours):

```powershell
Resolve-DnsName grimore.gg
```

Caddy gets the HTTPS certificate on its own once the domain points here, and retries until it does.

## Part 6. Deploy the code  `COMPUTER`

In a new PowerShell window, in the repository folder. Check the folder is the Grimore repository: the
first command should print `github.com/Nickbuildsdecks/grimore`.

```powershell
git remote -v
git fetch origin
git checkout main
git pull origin main
git merge origin/claude/playtest-play-realm
git push origin main
powershell -ExecutionPolicy Bypass -File .\deploy-gcp.ps1
```

The deploy builds the React app on your computer, so it needs `node` and `pnpm` there. It copies the
code to the server and starts the app, Postgres, Redis and Caddy.

**What happens on this first start, and why the next part exists:** the app finds an empty database,
creates its tables and the admin account, and starts the automatic card import. That import **fails**
on this first start: it writes columns (`power`, `toughness` and others) that only migration 0015
adds. The app logs the failure and keeps running, but no cards are imported. Part 7 fixes this.

## Part 7. Finish the database, import the cards, start the table  `VM`

Log in again (`ssh nickgothard5@<new IP>`), then:

```bash
cd ~/grimore
```

**7a. Run the migrations.** This starts the v2 API, which applies the migrations on start.
Nothing routes traffic to it.

```bash
sudo docker-compose --profile v2 up -d --build api
sudo docker logs -f grimore-api
```

Expect `[migrate] 0001_baseline.sql: legacy schema detected, marked as applied` (the app already
created those tables), then 14 `[migrate] applied ...` lines ending with
`0015_scryfall_card_rules_fields.sql`. Press **Ctrl+C** when
it says `api listening`. There is no data to lose yet, so if a line errors, paste it into a Claude
session before going on.

**7b. Import the cards.** Restarting the app retries the automatic import, which now succeeds because
the columns exist. It downloads Scryfall's card file itself, which takes several minutes:

```bash
sudo docker-compose restart app
sudo docker logs -f grimore-app
```

Wait for `Startup tasks complete.`, then **Ctrl+C**, and count the cards:

```bash
sudo docker exec grimore-postgres psql -U grimore_user -d grimore_db \
  -c "SELECT count(*) AS cards, count(power) AS with_power FROM scryfall_cards"
```

`cards` should be in the tens of thousands and `with_power` in the thousands. If `cards` is 0, the
log above names the reason.

**7c. Start the Play Realm table server.** Without it, `/react/play` loads but cannot open a table:

```bash
sudo docker-compose --profile v2 up -d --build realtime
sudo docker logs --tail=20 grimore-realtime
```

After a later deploy that changes `apps/realtime` or `packages/rules-engine`, run 7c again: the deploy
does not rebuild it.

## Part 8. Check it works  `COMPUTER` (browser)

1. `https://grimore.gg` loads, with a padlock.
2. Sign in as the admin account from Part 4, and with Google if you set `ADMIN_GOOGLE_EMAILS`.
3. **Play Realm** in the navigation goes to `/react/play`. Create a **Commander** table: it shows a
   code to share. Open the address in a private window, join with the code, and check both seats show.
4. Pick a starter deck on both seats and start a game with the rules engine. Cast a card or two.

## Part 9. Backups  `CONSOLE` and `COMPUTER`

Snapshots protect against a broken server or a bad change. They do **not** protect against a billing
lapse, because snapshots live in the same project and go with it. So use both.

**Daily snapshots** `CONSOLE` (skip if Part 2 already set one):
**Compute Engine → Snapshots → Snapshot schedules → Create snapshot schedule**: region as the
server, **Daily**, **14 days** retention. Then **Compute Engine → Disks → grimore → Edit → Snapshot
schedule** → choose it → **Save**.

**A copy off Google Cloud**, weekly and before any risky change. On the `VM`:

```bash
cd ~/grimore
sudo docker exec grimore-postgres pg_dump -U grimore_user grimore_db | gzip > grimore-$(date +%F).sql.gz
ls -lh grimore-*.sql.gz
```

Then on your `COMPUTER`, in any folder you keep backups in (put the real file name in place of the date):

```powershell
scp nickgothard5@<new IP>:~/grimore/grimore-2026-12-01.sql.gz .
```

---

## What changes for the other documents

- `cutover-runbook.md` Steps 2–4 and 4b assume an existing database. On a fresh server, Part 7 above
  replaces them. Its Step 0 variables are included in Part 4, and its Step 7 is Part 7c.
- The plain-HTTP block in the `Caddyfile` (`http://{$VM_IP}`) keeps working through the new `VM_IP`.
