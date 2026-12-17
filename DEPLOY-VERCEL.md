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
   - Optional email: `RESEND_API_KEY`, `TICKET_FROM_EMAIL`
4. **Redeploy** after adding the variables (Deployments > ... > Redeploy).
5. Open `https://your-site.vercel.app/admin`, enter your `ADMIN_TOKEN`, and select **Open registration**.

## Check it works
- `https://your-site.vercel.app/api/status` should return JSON like `{"open":false,"remaining":85,"capacity":85}`.
- If it says `Database is unavailable`, the Turso variables are missing or wrong. Fix them and redeploy.

Local development (`npm run dev`) is unchanged and still uses the local SQLite file.
