# Account setup (for the project owner)

DZA OS Agent's optional account runs on a **Supabase** project (free tier). The URL and the *publishable* key are public by design and are built into the app (`backend/app/cloud.py`; override with `DZA_SUPABASE_URL` / `DZA_SUPABASE_KEY`). Row-level security keeps every user to their own rows.

Project: `moqtuklvzwrxsgrljlqd` — `https://moqtuklvzwrxsgrljlqd.supabase.co`

## One-time steps (Google sign-in)

1. **Google Cloud Console → APIs & Services → OAuth consent screen.** Create the app (External). Basic scopes (`email`, `profile`, `openid`) need no Google verification. **Click "Publish app" (move it out of "Testing")** — while it is in Testing only the e-mail addresses you list as test users can sign in.
2. **Credentials → Create OAuth client ID → Web application.** Add this *Authorized redirect URI*: `https://moqtuklvzwrxsgrljlqd.supabase.co/auth/v1/callback`
3. **Supabase dashboard → Authentication → Sign In / Providers → Google:** enable it and paste the Google *Client ID* and *Client secret*.
4. **Supabase → Authentication → URL Configuration → Redirect URLs:** add `http://127.0.0.1:*/**` (the app listens on a random local port during sign-in; in these patterns `*` matches the port digits and `**` the rest of the path). Without this entry Supabase ignores the app's redirect and the sign-in never reaches the app.
5. Test: open the app → cloud icon → *Sign in with Google*. If Google sign-in is not enabled the app says so instead of opening a broken page.

## Database

`backend/cloud/schema.sql` creates the tables (`devices`, `agent_defs`, `relay`), their row-level-security policies and a clean-up job. It has already been applied to the project above. Re-running it is safe. Check **Advisors → Security** after any change.

## Things to know

- **Every installed copy of the public app shares this one free project.** Its quotas (database size, monthly active users, egress) apply to everyone, and a free project is **paused after about a week of inactivity**, which stops sign-in and linked computers for everybody until you restore it in the dashboard. The rest of the app is unaffected.
- The relay is polled (about every second while computers are talking, every few seconds otherwise); messages are deleted when read and by a 15-minute clean-up.
- Agent names and job texts are stored in plain text in `agent_defs`; everything else computers exchange is end-to-end encrypted.
- Definitions that a host runs must be signed by the host itself or by a computer approved on it (HMAC derived from the approved public keys), so nobody with only the Google password or database access can change what an agent does.
- To use your own project instead, apply `schema.sql` there, repeat the steps above, and set `DZA_SUPABASE_URL` / `DZA_SUPABASE_KEY` before launching.
