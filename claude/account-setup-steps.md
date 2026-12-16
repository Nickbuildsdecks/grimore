# Grimore 1.0: accounts and keys to set up (Dec 16 to 17)

Written Dec 16, 2026 for Nick. Every value below goes only into the server's own `.env` file
(`/opt/grimore/.env` on the new VM), never into chat, the repo or a doc.

Order: do Part 1 first, then Parts 2 to 4 in any order. Each part ends with the settings lines it
produces. Nothing here costs money on the free plans named.

---

## Part 1. Replace the leaked keys

The Aug 12 runbook in the public repo's history shows old values. Removing them from history doesn't
help, because anyone may have copied them already. The fix is new values.

1. **Gemini key.**
   1. Open Google AI Studio, signed in as the Grimore Google account, and go to **API keys**.
   2. Click **Create API key**, choose the **Grimore** Google Cloud project, and copy the new key.
   3. In the same list, delete every older key. The AI advisor stops working on any old server, which is fine because none is running.
   4. In Google Cloud, set a **monthly budget alert** on the billing account (Billing > Budgets & alerts), for example $10, with email alerts at 50%, 90% and 100%.
2. **Moxfield key.** Leave it out of 1.0. Moxfield import waits for Moxfield's written permission, so
   `MOXFIELD_USER_AGENT` stays unset. When permission comes, ask Moxfield for a fresh key in the same reply.
3. **Session secret, database password and admin password.** Make three new random values on the VM:

   ```
   node -e "for (const n of ['SESSION_SECRET','POSTGRES_PASSWORD','ADMIN_PASSWORD']) console.log(n + '=' + require('crypto').randomBytes(32).toString('hex'))"
   ```

   Paste the three lines it prints into `.env`, and save the admin password in your password manager.
   Pick a new `ADMIN_USER` name too, not the old one.

Settings this part produces:

```
GEMINI_API_KEY=...
SESSION_SECRET=...
POSTGRES_PASSWORD=...
ADMIN_USER=...
ADMIN_PASSWORD=...
```

---

## Part 2. Mail service (sign-up and password recovery emails)

Sign-up and password recovery refuse to run without mail, on purpose. Suggested provider: **Resend**.
Its free plan (checked Dec 15, 2026) sends 3,000 emails a month, at most 100 a day, which covers launch.
Any provider that offers SMTP on port 465 works the same way.

1. Sign up at resend.com with the Grimore email account.
2. Go to **Domains > Add domain**, enter `grimore.gg`, and pick the region nearest the server (US East).
3. Resend shows a few DNS records (TXT and MX for sending). Add each one at the company where grimore.gg's
   DNS is managed, exactly as shown. This changes DNS, so it's your step. It doesn't touch the website's own records.
4. Back in Resend, click **Verify**. It can take from minutes to a few hours.
5. Go to **API keys > Create API key**, name it `grimore-server`, permission **Sending access**,
   domain `grimore.gg`. Copy the key once; Resend won't show it again.

Settings this part produces (the username is literally `resend`, and the password is the API key):

```
SMTP_URL=smtps://resend:YOUR_RESEND_API_KEY@smtp.resend.com:465
MAIL_FROM="Grimore <no-reply@grimore.gg>"
```

**Code gap, mine to close:** the 1.0 server doesn't have an email-sending library yet, so these settings
alone won't send mail. See the open question on the task.

---

## Part 3. Google sign-in client

1. In Google Cloud console, open the **Grimore** project, then **APIs & Services > OAuth consent screen**.
2. Choose **External**. Fill in:
   - App name: `Grimore`
   - User support email and developer contact: the Grimore email account
   - App home page: `https://grimore.gg`
   - Privacy policy: `https://grimore.gg/privacy`
   - Terms of service: `https://grimore.gg/terms`
   - Authorized domain: `grimore.gg`
3. Scopes: add only `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`. These three
   need no Google review.
4. Click **Publish app** so anyone can sign in, not only test users.
5. Go to **Credentials > Create credentials > OAuth client ID**. Application type **Web application**,
   name `Grimore web`.
6. Under **Authorized JavaScript origins**, add:
   - `https://grimore.gg`
   - `https://www.grimore.gg`
   - `http://localhost:3000` (for testing on your computer)
7. Leave redirect URIs empty. Grimore uses Google's sign-in button, which doesn't need one.
8. Click **Create** and copy the **Client ID** (it ends in `.apps.googleusercontent.com`). The client
   secret isn't used.

Settings this part produces (the admin email is the Google account that should open as the admin):

```
GOOGLE_CLIENT_ID=....apps.googleusercontent.com
ADMIN_GOOGLE_EMAILS=your-google-address
```

---

## Part 4. Sentry (error alerts)

1. Sign up at sentry.io on the free **Developer** plan.
2. Create a project: platform **Node.js** (Express), alert frequency **Alert me on every new issue**,
   name `grimore-server`.
3. Copy the **DSN** shown after creating it (Settings > Client Keys (DSN) if you miss it).
4. Under **Alerts**, confirm new issues email you.

Settings this part produces:

```
SENTRY_DSN=https://...ingest.sentry.io/...
```

**Code gap, mine to close:** the 1.0 server doesn't report errors to Sentry yet. See the same open
question on the task.

---

## Already handled in the code

- Admin emails come only from `ADMIN_GOOGLE_EMAILS`, with exact matching. Nothing is hard-coded.
- `TCGPLAYER_AFFILIATE_ID=xJoE0d` and `SOCKET_ALLOWED_ORIGINS=https://grimore.gg,https://www.grimore.gg`
  go in `.env` at deploy, per the deploy-day doc.
- The privacy policy and terms are drafts at `/privacy` and `/terms` on the release branch. Fill in every
  `[BRACKETED]` value before launch.
