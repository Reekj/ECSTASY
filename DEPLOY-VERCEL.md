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
open checkout from their pass or enter the ticket reference from their confirmation email on `/tents`.
A verified payment creates a unique four-digit tent ID. Organizers can find
purchases and export a CSV under **Tent bookings** in `/admin`.

### WhatsApp booking and manual bank transfer

Set `TENT_PAYMENT_METHOD=whatsapp_transfer`, `TENT_PUBLIC_ORIGIN`, and
`TENT_BOOKING_OPEN=1` in the target environment. A preview must use
`TENT_TEST_MODE=1` and an isolated Turso database. Preview suppresses ordinary ticket emails and organizer alerts. To test tent
confirmations, configure `TENT_TEST_RECIPIENT_EMAIL` and
`TENT_TEST_RECIPIENT_PHONE` (E.164 format) for the preview branch. A test
booking must use both exact values. Leave these unset to suppress all preview
delivery.

The buyer provides their active ticket and selects up to 100 tents per
booking. Checkout saves the total at ₦15,000 per tent and opens a prefilled
WhatsApp chat with the organizer at +234 903 473 7321. The buyer taps Send.
Share the receiving account details privately in that conversation.

In **Tent Bookings → Review transfer**, check the incoming credit in your
bank's transaction history. Match the amount and the booking reference from
WhatsApp. Enter the unique credit reference from the receiving bank and
approve. Use the same type of bank reference for every approval. The database
accepts it once and assigns one ID per tent. The private ticket and booking
receipt show the updated payment status and all assigned IDs.

### Confirmation delivery

For direct Meta WhatsApp delivery, use `TENT_WHATSAPP_PROVIDER=meta` and set
`WHATSAPP_CLOUD_ACCESS_TOKEN`, `WHATSAPP_CLOUD_APP_SECRET`,
`WHATSAPP_CLOUD_VERIFY_TOKEN`, `WHATSAPP_CLOUD_PHONE_ID`, and
`WHATSAPP_CLOUD_NUMBER` (international digits). Keep the access token, app
secret and verification token in server-only Secret variables. Point Meta at
the environment's `/api/tents/whatsapp-webhook` and subscribe the WhatsApp
account to `messages`. Meta needs HTTPS access to that route. Use the sandbox
number and a verified test recipient on the isolated preview branch.

The buyer sends the booking reference from the WhatsApp number on their
ticket. The signed incoming message opens the service window. An approved
booking triggers a text confirmation containing every tent ID within that
window. If the window has closed, the confirmation page lets the buyer send
the reference again. The integration has no paid-template fallback. The
organizer dashboard records `delivered` when Meta confirms delivery.

Email uses the existing transactional sender. To send WhatsApp confirmations,
through Brevo, link a WhatsApp Business sender and create an approved Utility
template. Use an immediate WhatsApp action in the automation triggered by
`ecstasy_tent_paid`. Allow the contact to enter again for a separate booking.
Enable `TENT_BREVO_WHATSAPP=1` after testing the sender, the automation, and the
template with a controlled number. Buyers opt in on the booking form.

Use `params.tent_ids` in the template to include every ID, for example:

> Thank you for booking with ECSTASY. We received {{ params.amount }} for your
> tent booking. Your tent IDs are {{ params.tent_ids }}. Each tent includes a
> bed, two pillows and a blanket. Show these IDs at tent collection.

The event also includes `params.quantity`, `params.booking_reference`, and
`params.instructions`. Verify that the automation resolves the recipient from
the WhatsApp number on the ticket and that the approved message includes all
IDs for a multi-tent booking. The dashboard's **queued** status means Brevo
accepted the event. Check Brevo for actual WhatsApp delivery.

### Paystack

1. Set `TENT_PUBLIC_ORIGIN` to the HTTPS origin for that environment and
   `PAYSTACK_SECRET_KEY` as a server-only variable. Set Paystack's webhook URL
   to that origin followed by `/api/tents/webhook`. If using a separate Paystack
   signing secret, store it as `PAYSTACK_WEBHOOK_SECRET`. For Preview, scope
   `TENT_TEST_MODE=1`, the test-mode keys, `TENT_TEST_DATABASE_URL`, and
   `TENT_TEST_DATABASE_AUTH_TOKEN` to the tent branch. The app uses that database
   for the entire preview and uses the Vercel branch URL as the default callback
   origin. Preview notifications follow the same test-recipient restriction.
2. Set `TENT_PAYMENT_METHOD=paystack` and `TENT_BOOKING_OPEN=1` in the isolated
   test environment, redeploy, and check Paystack's callback and webhook. For
   production, set the live key before opening sales.

Buyers can resume a pending Paystack checkout from their private confirmation
page. The dashboard can recheck Paystack and retry failed notifications. Keep
private confirmation links, exported contact details, and API credentials out
of public channels.
