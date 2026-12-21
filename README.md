# ECSTASY RAVE — Full-stack release 2.0

> **Deploying on Vercel?** See [DEPLOY-VERCEL.md](DEPLOY-VERCEL.md).

Event: Wednesday, 23 December 2026 • Lighthouse Beach, Tarkwa Bay, Lagos • NIWA Jetty **before 5 PM WAT** for the boat transfer • Rave starts 9 PM WAT. 190 complimentary passes, one per attendee. No payment details or gateway are needed for this ₦0 checkout.

## Run locally (macOS / Windows / Linux)
Install Node.js **22.13 or later** (Node 22 LTS recommended), then open your terminal in this folder:

```sh
npm ci
cp .env.example .env.local
npm run dev
```

Edit `.env.local` first and replace `LOCAL_ADMIN_TOKEN` with a strong random secret (on Mac: `openssl rand -hex 24`). Keep it private. On Windows PowerShell use `Copy-Item .env.example .env.local`. Open http://localhost:5173 for the website and http://localhost:5173/admin for the dashboard. Sign in with the local token. The local SQLite database is automatically created at `.local/ecstasy.sqlite`; local records are separate from the hosted database. The API runs on port 8787 via Vite's proxy. The public form begins closed; open it in the organizer dashboard when ready.

```sh
npm test       # backend integration tests, isolated from your local/live records
npm run build  # type check + browser assets + hosted Worker bundle
npm run preview # serve production build and local API at http://127.0.0.1:8787
```

This local-development ZIP deliberately excludes generated `dist/` files, installed dependencies, databases, private tokens and real email secrets. Run `npm run build` to regenerate the complete production build. The exported hosting manifests omit the original platform project ID; if independently deploying to a managed Site, set the target project ID in `.openai/hosting.json` and rebuild.

## Organizer workflow
1. Open `/admin`. Hosted access is restricted by the platform's verified user identity and the server-side `ADMIN_EMAILS` allowlist; local access uses your token.
2. Check capacity and email configuration. Select **Open registration** when ready to issue passes. The initial capacity is 190. To increase it, enter the number of additional tickets in the dashboard and select **Add tickets**. The server enforces the saved cap atomically and rejects duplicate normalized emails or phone numbers.
3. Attendees register and review their details; checkout is free. The backend issues a unique, private pass URL, QR and printable PDF. If email is configured, it automatically sends the pass and PDF attachment in the background. If not configured, guests must download the pass immediately.
4. Use the dashboard to search names/contact details, refresh counts, export CSV, copy a private pass link, retry an unsent email or cancel an unused ticket. Keep contact data and CSV exports private. A cancelled ticket frees a spot; its QR is invalidated. To prevent duplicate bookings, cancelled contact details are not automatically re-registered.
5. At NIWA Jetty/entrance, staff use **Start camera** (HTTPS or localhost and camera permission required), or enter the visible EYC reference, then validate. One check-in per ticket, enforced on the server. An already-used code will not admit a second person. For actual event operations have a reliable internet connection and a separate backup attendance export. Do not share organizer credentials with guests.

## Connect automated ticket emails (Resend)

For Vercel and a sender without a custom domain, follow [the Brevo setup in the Vercel guide](DEPLOY-VERCEL.md#send-tickets-and-organizer-alerts-with-brevo). Set `TICKET_NOTIFY_EMAIL` to receive a separate organizer alert for each confirmed booking with either provider.

1. Create a Resend account at https://resend.com and add a sending domain you control.
2. Add the DNS records provided in the Resend domain verification screen and wait for verification. Use a sender on the verified domain, e.g. `ECSTASY RAVE <tickets@your-domain.example>` (replace with your real sender).
3. Create a restricted email-sending API key. Never put this in the frontend or source repository.
4. Local: put `RESEND_API_KEY` and `TICKET_FROM_EMAIL` in `.env.local`, then restart the dev server. Hosted: configure the same two values as server-only environment settings/secrets and publish using the new environment revision. Preserve `ADMIN_EMAILS` in the hosted configuration. The provider must accept outbound requests to `https://api.resend.com/emails`.
5. Test using a separate local database and an email address you own before opening live registration. Confirm the inbox actually receives the message and PDF. Provider accepted status is not a guarantee of inbox delivery. Failed/not-configured status is visible in the dashboard; retry after fixing configuration. Do not paste live API keys into public chat or commit them.

## Music and artwork
The official soundtrack is **Birthday Groove — Shisa_Sterling, Moh&DaLee** (the supplied, unmodified MP3), stored at `public/assets/birthday-groove.mp3`. It plays during the preloader and loops throughout the single-page experience when browser policy permits. If autoplay is blocked, the first pointer or keyboard interaction starts sound; a persistent sound control allows muting/unmuting. The current loader uses layered motion rather than real 4K volumetric face animation. Artwork is derived from the approved original ECSTASY concept assets; the lineup features typographic artwork for DR TONELL and DJ SPLAX. PDF names use a simplified Latin font, while attendee records and digital tickets retain the original text.

## Visual signal glitch

The public landing experience now has a randomized, 760 ms analog signal break approximately every 5–8 seconds after its initial pulse. It uses chromatic edge separation and lightly tinted horizontal scan bands without strobe flashes. It pauses while the loader, checkout or menu is open, when the tab is hidden, and for reduced-motion preferences. Update the treatment in `src/glitch.tsx` and the signal CSS at the end of `src/style.css`. Ticket and organizer routes are unaffected.

## Architecture
- `src/` — React 19, TypeScript, Tailwind, GSAP, registration, digital ticket, organizer dashboard and audio
- `public/assets/` — offline-packaged visual assets and official soundtrack
- `worker/` — Fetch API routes, server validation, QR/PDF generation, email provider integration
- `drizzle/0000_ticketing.sql` — D1/SQLite schema migration
- `scripts/` — local dev/API, build tooling and SQLite adapter
- `tests/` — capacity, authentication, duplicate details, QR/PDF, concurrent scans and mocked email tests
- `music/` — source for the retired temporary loop
- `dist/client/` and `dist/server/index.js` — deployable build; managed Site uses durable D1 binding `DB`

Before launch, confirm organizer sign-in on the hosted domain, complete email and sender verification, verify event date/logistics and any staff access, and test camera scanning on the phones used at the gate. No real email has been sent by the automated test suite.
