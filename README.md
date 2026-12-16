# Client work dashboard

## Run locally

```powershell
npm install
npm run dev
```

By default the development server listens on `127.0.0.1:5173` and stores application data in the ignored `database/` JSON files. Run `npm test` for the API, authentication, recovery, profile, and storage tests. Run `npm run build` to create the production frontend.

## Persistence and migration

- Local development uses `database/tasks.json`, `database/users.json`, `database/shares.json`, and `database/security.json`.
- Set `DATABASE_URL` (or `POSTGRES_URL`) to use PostgreSQL. The server creates a `client_work_state` JSONB row and serializes state changes with a transaction-level advisory lock.
- When a PostgreSQL database is first initialized, existing local JSON data is imported once. Keep `DATABASE_DIR` pointed at the source JSON directory during that first startup if the files are outside the default `database/` directory. Back up the JSON files and database before migrating.
- On Vercel, PostgreSQL is required because serverless filesystems are not persistent. Configure a hosted PostgreSQL connection string before deployment.
- Runtime JSON data and environment files are excluded from Git. Never commit account data or credentials.

## Accounts and project access

- Member registration requires a username, display name, email, and a password of at least 12 characters. Publicly registered accounts always receive the `member` role. Admins sign in at `/admin`; administrator registration is shown there only when `ADMIN_REGISTRATION_TOKEN` is configured, and the submitted token must match it.
- Projects are private to their owner unless explicitly shared. Editors can change project content; only the owner can delete a project or manage its shares. Viewers are read-only.
- Members see only projects they own or that are shared with them. Category filters and category choices are derived from that same visible-project list. Admins can view all projects and categories, but see projects they do not own as read-only unless explicitly shared with editor access.
- Admins can remove member accounts from the **Manage users** sidebar item. The removed member's owned projects transfer to the removing admin, their access grants on other projects are revoked, and existing shares on transferred projects are preserved. Admin accounts cannot be removed through this screen.
- Owners can share from a project card's three-dot menu by registered email. The recipient must register with that email before sharing.
- Passwords are stored as salted scrypt hashes. Session cookies are HttpOnly and SameSite; session signing uses `SESSION_SECRET`. Local development generates a temporary secret if none is set, so sessions expire when the process restarts.
- To create an account from a private terminal prompt rather than the registration page, run:

  ```powershell
  npm run create-account -- chirag chirag.yourdevexpert@gmail.com
  ```

  The command creates a member account, asks for a display name, and prompts twice for a compliant password without echoing it. To provision a separate administrator:

  ```powershell
  npm run create-admin -- administrator admin@example.com
  ```

  The administrator command also prompts privately for the password and creates an `admin` account. Both commands write to PostgreSQL when `DATABASE_URL` is set, otherwise to the local JSON store. Do not pass passwords as command-line arguments or put them in source files.

To enable administrator registration in the `/admin` page, configure a private `ADMIN_REGISTRATION_TOKEN` of at least 32 bytes. Anyone with this token can register an administrator, so keep it in the hosting provider's secret settings and rotate or remove it when registration should be closed. The private CLI remains available for administrator provisioning without enabling the web registration form.

Generate and set a local token in the same PowerShell session used to start the app:

```powershell
$env:ADMIN_REGISTRATION_TOKEN = node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('base64url'))"
npm run dev
```

In production, add the token directly to the host's secret settings and redeploy/restart; do not commit it.

## Deploy to Vercel

1. Provision a PostgreSQL database and add its connection string as `DATABASE_URL` in the Vercel project settings.
2. Generate a random secret locally, then set the resulting value as `SESSION_SECRET` in Vercel. Use the same secret across all environments/instances that should share sessions; use at least 32 bytes of entropy.
3. Configure the SMTP environment variables below if password recovery email is required.
4. Deploy. Vercel builds the Vite frontend from `dist/`. The `/api/:path*` rewrite sends API requests to the shared serverless handler while preserving the original API path for routing.
5. To provision an administrator and/or the requested `chirag` member account, run `npm run create-admin -- <username> <email>` and `npm run create-account -- chirag chirag.yourdevexpert@gmail.com` in a private local terminal with `DATABASE_URL` pointing to the same database. Enter a new password of at least 12 characters at each hidden prompt.

For example, generate a suitable secret locally with PowerShell:

```powershell
$env:SESSION_SECRET = node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Copy it directly into the hosting provider's secret/environment settings; do not share it in chat or commit it.

## Self-hosted Node deployment

Build and run with:

```powershell
npm run build
$env:HOST = '0.0.0.0'
$env:PORT = '5173'
$env:DATABASE_URL = 'your-postgresql-connection-string'
$env:SESSION_SECRET = 'your-stable-random-secret-of-at-least-32-bytes'
npm start
```

Put the app behind an HTTPS reverse proxy and set `COOKIE_SECURE=true`. Keep the database persistent and backed up. The default host is intentionally `127.0.0.1`; expose it only when the host firewall and HTTPS proxy are configured.

## Password recovery email

SMTP configuration is read from the runtime environment; the app selects implicit TLS for port 465 and STARTTLS for other ports by default. SMTP provider credentials must be configured by the operator and cannot be inferred by Vercel or the Node host.

```powershell
$env:SMTP_HOST = 'smtp.example.com'
$env:SMTP_PORT = '587'
$env:SMTP_USER = 'your-smtp-username'
$env:SMTP_PASS = 'your-smtp-password'
$env:SMTP_FROM = 'Client Work <no-reply@example.com>'
npm run dev
```

Optional settings are `SMTP_SECURE=true` for implicit TLS, `SMTP_REQUIRE_TLS=false` only for local testing, and `DATABASE_SSL=true` when the PostgreSQL provider requires SSL. Configure these values in Vercel project settings or the Node host's secret manager in production; do not commit them.

Recovery codes are six digits, expire after 10 minutes, and allow at most five verification attempts. A successful code reveals the username and issues a single-use, short-lived password-reset token. Password resets revoke the user's existing sessions. If SMTP is missing or delivery fails, the API reports an explicit error rather than claiming the email was sent.

## Validation notes

The automated suite exercises local JSON-backed member/admin registration and login, project sharing and privacy, member removal, OTP recovery, logout, and profile updates. A live PostgreSQL connection, deployed Vercel function, and delivery to a real SMTP provider require deployment credentials and should be smoke-tested after those services are configured.
