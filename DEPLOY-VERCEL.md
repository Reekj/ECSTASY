# Deploying ECSTASY RAVE on Vercel

## Why the original upload failed on Vercel
1. **Wrong output folder.** The build puts the website in `dist/client`, but Vercel's Vite preset serves `dist`, which has no `index.html`, so it showed a 404. `vercel.json` now points to `dist/client`.
2. **The backend never ran.** The `/api` routes were written as a Cloudflare-style Worker using a D1 database binding (`env.DB`), which Vercel doesn't provide. Registration, tickets and the admin dashboard all failed. They now run as a Vercel Function (`api/index.js`) backed by a Turso database (hosted SQLite, so the same schema and SQL work unchanged).
3. **Organizer sign-in depended on the previous host.** Admin access relied on `oai-authenticated-user-*` headers from that platform's sign-in. On Vercel you sign in at `/admin` with an `ADMIN_TOKEN` secret instead.
4. **Page routes.** `/admin` and `/ticket/<id>` are now rewritten to the app so refreshing those pages doesn't 404.

## Set up (about 10 minutes)
1. **Create the database (free).** Go to https://turso.tech, sign up and create a database. Copy its **URL** (`libsql://...`) and create an **auth token**. (Or in Vercel: Storage > Marketplace > Turso, which fills in the variables for you.) Tables are created automatically on the first request.
2. **Import the project** into Vercel (upload to GitHub and import, or run `npx vercel` in this folder). The settings come from `vercel.json`; don't override the build or output settings.
3. **Add Environment Variables** (Project > Settings > Environment Variables):
   - `TURSO_DATABASE_URL`: your database URL
   - `TURSO_AUTH_TOKEN`: your database token
   - `ADMIN_TOKEN`: a long random secret, at least 16 characters (e.g. `openssl rand -hex 24`)
   - Email: `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `TICKET_NOTIFY_EMAIL` as described below.
4. **Redeploy** after adding the variables (Deployments > ... > Redeploy).
5. Open `https://your-site.vercel.app/admin`, enter your `ADMIN_TOKEN`, and check email configuration.

## Send tickets and organizer alerts with Brevo

1. Create a [free Brevo account](https://www.brevo.com/pricing/). In [Brevo Senders](https://app.brevo.com/senders), add an inbox you control under the name **ECSTASY RAVE** and complete email verification. For free mailbox addresses Brevo may replace the visible sender with its relay address. Replies go to your verified inbox. [Brevo sender requirements](https://help.brevo.com/hc/en-us/articles/14925263522578-Comply-with-Gmail-Yahoo-and-Microsoft-s-requirements-for-email-senders)
2. Create a key in [Brevo API Keys](https://app.brevo.com/settings/keys/api). In **Vercel → Project → Settings → Environment Variables**, set `BREVO_API_KEY` to that key, `BREVO_SENDER_EMAIL` to the verified inbox, and `TICKET_NOTIFY_EMAIL` to the inbox that should get booking alerts. For multiple inboxes, separate the addresses with commas. The sender address can also receive alerts.
3. Redeploy. Use an isolated preview database and inboxes you control for a test booking. Check that the attendee receives the private pass link and PDF, and that the organizer receives the attendee name and ticket reference. The dashboard tracks provider acceptance separately for each email and can retry either send for a confirmed reservation.

Brevo Free includes 300 messages per day. A full event of 190 new reservations uses 380 deliveries with one organizer inbox before test sends or retries. Existing Resend installs can keep `RESEND_API_KEY` and `TICKET_FROM_EMAIL` and add `TICKET_NOTIFY_EMAIL` for alerts. [Brevo transactional email](https://www.brevo.com/products/transactional-email/)

## Check it works
- `https://your-site.vercel.app/api/status` should return JSON like `{"open":false,"remaining":190,"capacity":190}`.
- If it says `Database is unavailable`, the Turso variables are missing or wrong. Fix them and redeploy.

Local development (`npm run dev`) is unchanged and still uses the local SQLite file.

## Tent checkout

A confirmed ECSTASY ticket is required to buy a ₦15,000 tent. Buyers can
open checkout from their pass or paste their private ticket link on `/tents`.
A verified payment creates a unique four-digit tent ID. Organizers can find
purchases and export a CSV under **Tent bookings** in `/admin`.

1. Set `TENT_PUBLIC_ORIGIN` to the HTTPS origin for that environment and
   `PAYSTACK_SECRET_KEY` as a server-only variable. Set Paystack's webhook URL
   to that origin followed by `/api/tents/webhook`. If using a separate Paystack
   signing secret, store it as `PAYSTACK_WEBHOOK_SECRET`. For Preview, scope
   `TENT_TEST_MODE=1`, the test-mode keys, `TENT_TEST_DATABASE_URL`, and
   `TENT_TEST_DATABASE_AUTH_TOKEN` to the tent branch. The app uses that database
   for the entire preview and uses the Vercel branch URL as the default callback
   origin. Real email and WhatsApp delivery are disabled in this preview.
2. The website reuses the configured transactional email sender. To enable
   WhatsApp, connect the WhatsApp Business number in Brevo and use an approved
   Utility template in a custom-event automation triggered by
   `ecstasy_tent_paid`. Template variables are `params.tent_id`,
   `params.tent_name`, `params.amount`, `params.instructions`, and
   `params.booking_url`. Verify that the automation resolves the recipient
   from the WhatsApp number and uses the event fields, then enable
   `TENT_BREVO_WHATSAPP=1`. The dashboard's **queued** status means Brevo
   accepted the event. Check Brevo for actual WhatsApp delivery.
3. Set `TENT_BOOKING_OPEN=1` in the isolated test environment, redeploy, and
   test Paystack's callback and webhook, the customer confirmation, and the
   CSV. Check the messaging channels separately using controlled recipient
   addresses. Enable production sales after confirming the offer and reviewing
   any outstanding test or payment reconciliation issues.

Buyers can resume a pending Paystack checkout from their private confirmation
page. The dashboard can recheck Paystack and retry failed notifications. Keep
private confirmation links, exported contact details, and API credentials out
of public channels.
