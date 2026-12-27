# Pocket Diary

A self-hosted, responsive note-taking app for capturing, organizing, searching, and managing personal or team notes. Pocket Diary provides a clean notes-first interface backed by a Fastify API and SQLite, with workspaces and tenant-aware access controls.

Repository: [github.com/raushan2015/Pocket-Diary](https://github.com/raushan2015/Pocket-Diary)

## Contents

- [Screenshots](#screenshots)
- [Features](#features)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Quick start with Docker](#quick-start-with-docker)
- [Local development](#local-development)
- [Configuration](#configuration)
- [Testing](#testing)
- [Data and file storage](#data-and-file-storage)
- [Security notes](#security-notes)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [License](#license)

## Screenshots

### Desktop View

| Workspace Dashboard & Notes Grid | Note Editor (Markdown & Split Preview) |
| :---: | :---: |
| ![Desktop Dashboard](docs/screenshots/desktop-dashboard.png) | ![Desktop Editor](docs/screenshots/desktop-editor.png) |

| Landing Page |
| :---: |
| ![Desktop Landing](docs/screenshots/desktop-landing.png) |

### Mobile Device View

| Mobile Landing | Mobile Dashboard | Mobile Note Editor |
| :---: | :---: | :---: |
| ![Mobile Landing](docs/screenshots/mobile-landing.png) | ![Mobile Dashboard](docs/screenshots/mobile-dashboard.png) | ![Mobile Editor](docs/screenshots/mobile-editor.png) |

### Internationalization (English / 日本語)

| Language Switcher | Japanese Landing | Japanese Sign-in |
| :---: | :---: | :---: |
| ![Language Switcher](docs/screenshots/i18n-language-switcher.png) | ![Japanese Landing](docs/screenshots/i18n-landing-japanese.png) | ![Japanese Auth](docs/screenshots/i18n-auth-japanese.png) |

## Features

### Notes and organization

- Create, edit, archive or move notes to trash, and restore trashed notes.
- Search note content with SQLite full-text search.
- Organize notes in workspaces, folders, categories, and labels.
- Pin important notes and mark favorites.
- Filter notes and sort by supported fields such as update time, creation time, due date, priority, and title.
- Set note status, priority, due dates, and checklist items.
- Choose a persistent note-card color.
- Upload and manage supported image attachments.
- Responsive, mobile-friendly interface with dark and light themes.
- Interface languages: English and Japanese (日本語), switchable from the navbar; English is the base dictionary and the choice is stored locally — see the [i18n guide](docs/architecture/guides/i18n-guide.md) to add more languages.

### Accounts and workspaces

- User registration and sign-in with password strength meter and confirmation.
  Passwords must be at least 8 characters and contain a letter and a number
  (enforced server-side, not just by the client meter).
- Password hashing and cookie-based sessions, with active-session management
  (list devices, sign out one device, or sign out of all other devices) and
  password change in Account Settings. Session cookies are stored server-side
  only as SHA-256 hashes; changing your password revokes every other device.
- Per-user account deletion (requires the current password): solo workspaces are
  removed, while notes you created in other people's workspaces are reassigned
  to those workspace owners instead of disappearing.
- Workspace membership and role-aware authorization (owner, admin, editor, viewer).
  Members can leave a workspace themselves; owners can transfer ownership.
  Only the owner may grant or change admin roles.
- Email invitations with shareable invite links: invite by email, copy or revoke
  pending invitations, change member roles, and remove members. Members are
  always added through invitations — never silently pulled into a workspace.
- Tenant-aware data access to help prevent cross-workspace data exposure.
- Import legacy browser-stored notes through the migration workflow, and import
  notes from Google Keep (Google Takeout ZIP) or Markdown (.md) files directly in
  Account Settings — each Markdown file becomes a new note carrying the full
  document contents, with frontmatter title/tags applied.

### Reminders

- Keep-style reminder popover (later today, tomorrow, next week, custom time) on notes.
- Server-side reminder scanning creates persistent in-app notifications with
  unread badge and dropdown, so reminders fire even when the note list is not loaded.
- Optional email delivery (SMTP) and Web Push (VAPID) so reminders reach users
  outside the app; both degrade gracefully to in-app notifications when unconfigured.

### AI assistant (privacy-first, optional with Full Control mode)

- **10 supported AI providers** ([`registry.ts`](backend/src/services/ai/registry.ts)):
  - **Bring-your-own API key (BYOK):** **OpenAI**, **Google Gemini**, **DeepSeek**, **NVIDIA NIM**, **Anthropic (Claude)**, **Mistral AI**, **Groq**, and **OpenRouter** — multiple configurations per provider, connection tests, and model selection. Keys are encrypted at rest with AES-256-GCM (`AI_CREDENTIAL_ENCRYPTION_KEY`) and are never returned by the API or stored in the browser.
  - **Keyless / Subscription options:** **Ollama (Local)** and **Google Subscription via Antigravity CLI (`agy`)**. The `agy` binary is pre-installed into `/usr/local/bin/agy` during the Docker image build (`Dockerfile`), with a headless OAuth sign-in flow built into AI Settings (displays the Google login URL/code so users paste the callback/authorization code back into the UI) and per-user isolated credential homes (`/app/data/agy-homes/<userId>`).
- **Persistent multi-device AI chat & token telemetry:** Conversations are stored per user + workspace on the server, stream via SSE (`Last-Event-ID` reconnect), support selectable **Thinking Effort** (`Auto`, `Low`, `Medium`, `High`) on supported reasoning models, and record cumulative per-message token usage (`inputTokens`, `outputTokens`, `cacheReadTokens`, tool rounds) displayed directly on assistant replies.
- **Scoped by default, opt-in Full Control (`tools.service.ts`):** Chat starts in **Scoped mode** (Full Control off by default). Users can explicitly toggle **Full Control** in chat to allow the assistant to manage notes, calendar reminders, folders, categories, tags, and invites across workspaces they belong to (`workspaceId`), enforced server-side by RBAC (`viewer` remains strictly read-only). Destructive and privilege-changing actions (`delete_note` permanent, `empty_trash`, `remove_member`, `transfer_ownership`, `leave`, attachment `delete`, `manage_invites` `create`, and `manage_workspaces` `change_role`) **always** require an explicit UI confirmation click before executing, `read_note` and revision history require a live user grant, AI replies never load remote images automatically, and `link_preview` only fetches URLs explicitly typed by the user:
  - **Notes & Trash:** `list_notes`, `search_notes`, `read_note` (grant-required), `create_note`, `update_note`, `delete_note` (Trash or confirmation-gated permanent delete), `restore_note`, `empty_trash` (confirmation-gated).
  - **Calendar, Reminders & Notifications:** `set_reminder`, `get_calendar_schedule`, `list_notifications`, `mark_notifications_read`.
  - **Organization:** `manage_folders`, `manage_categories`, `manage_tags`.
  - **Workspaces, Members & Invites:** `manage_workspaces` (`list`, `create`, `rename`, `storage`, `members`, `activities`, plus confirmation-gated `change_role`, `leave`, `remove_member`, `transfer_ownership`) and `manage_invites` (`list`, confirmation-gated `create`, `revoke`).
  - **Revisions, Ordering, Previews, Attachments & Exports:** `manage_note_extras` (grant-required `versions`, `reorder`, user-typed-URL-only SSRF-safe `link_preview`), `manage_attachments` (`list`, confirmation-gated `delete`), and `export_data` (`workspace_json` with ungranted note bodies and metadata withheld, and RFC-5545 `calendar_ics` schedule export).
- **Per-note AI privacy & redaction pipeline:** Notes default to **Only when I ask (`current_only`)** and can be set to **Never share with AI (`blocked`)** or **May be used in AI Search (`search_allowed`)**, with optional protected passages replaced by `[REDACTED]` before any provider call. Notes marked `blocked` remain unreadable everywhere, and ungranted `current_only` notes withhold bodies as well as titles, tags, and reminder locations until a live grant is approved (including via the in-chat **Allow reading this note** button).
- **Two-stage local search:** Discovery searches run locally on SQLite FTS without leaking note content; reading notes externally requires Stage B approval and short-lived, version-bound grants. See [the AI assistant guide](docs/ai-assistant/README.md) for the security architecture and API endpoints.

### Operations

- Docker image and Docker Compose deployment.
- Persistent SQLite database and attachment storage in the application data volume.
- Scheduled SQLite online backups with retention, plus optional off-host
  replication (`BACKUP_REPLICATION_DIR`) outside the data volume.
- Backup status (last snapshot, replication state) visible in Account Settings.
- Request schema validation at all API boundaries and global rate limiting.
- Health endpoint for container health checks.
- Backend unit/integration tests and browser-based end-to-end tests.

> Pocket Diary is an actively developed project. Review [Known limitations](#known-limitations) before using it for sensitive or business-critical data.

## Architecture

The project is organized into three main areas:

| Path | Purpose |
| --- | --- |
| `frontend/` | Single-page web interface (Vite build + Node static/proxy server), CSS, client-side state, API client, editor enhancements, AI chat/settings UI, and Markdown rendering. |
| `backend/` | Fastify server, authentication, authorization, workspace logic, note services, AI assistant engine (`backend/src/services/ai/`), database schema/migrations, and API routes. |
| `tests/` | Playwright e2e regression suite, split into independent journey files under `tests/e2e/` plus the shared harness in `tests/e2e/_helpers.js`. |
| `Dockerfile` | Multi-stage container build (backend TypeScript build, Vite frontend build, and system-wide Antigravity CLI `agy` installation). |
| `docker-compose.yml` | Local and self-hosted container deployment. |

The backend uses **Node.js**, **TypeScript**, **Fastify**, and **SQLite**. Drizzle ORM is included for database access/schema work, with `better-sqlite3` as the SQLite driver. The frontend uses JavaScript, HTML, and CSS built with Vite. Backend tests use Vitest (`backend/test/`, 29 test files / 233 tests), and browser end-to-end tests use Playwright.

The application container serves the frontend and proxies application API requests to the backend. SQLite and uploaded attachments are stored under the persistent application data directory.

## Requirements

For the recommended Docker deployment:

- Docker Engine
- Docker Compose v2
- A host port available for the web interface (8080 by default)

For development without Docker:

- Node.js 24 or compatible
- npm
- Build tools required by `better-sqlite3` on platforms without a prebuilt binary
- Chromium installed through Playwright for browser tests

## Quick start with Docker

1. Clone the repository:

   ```bash
   git clone https://github.com/raushan2015/Pocket-Diary.git
   cd Pocket-Diary
   ```

2. Create a local environment file and generate a unique cookie secret:

   ```bash
   cp .env.example .env
   ```

   Generate a secret with:

   ```bash
   openssl rand -hex 32
   ```

   Put the generated value in `.env` as `COOKIE_SECRET`. Never commit this file.

3. Build and start the app:

   ```bash
   docker compose up -d --build
   ```

4. Open [http://localhost:8080](http://localhost:8080), or use the port configured with `PORT`.

5. Check service health:

   ```bash
   curl http://localhost:8080/health
   docker compose ps
   docker compose logs -f pocket-diary
   ```

To stop the app without deleting persistent data:

```bash
docker compose down
```

Do not use `docker compose down -v` unless you intentionally want to delete the named data volume and its contents.

## Local development

### Backend

```bash
cd backend
npm ci
npm run dev
```

Build the backend:

```bash
npm run build
```

Run backend tests:

```bash
npm test
```

The backend supports environment-based configuration. For local development, check the database configuration and server startup code under `backend/src/`.

### API reference (Swagger/OpenAPI)

The complete API reference is generated from the Fastify route schemas and
served as Swagger UI at **`/docs`** — reachable both directly on the backend
port and through the frontend's reverse proxy (`http://your-instance/docs`),
so it works the same in development and production.

- Every endpoint is documented with its parameters, request body, responses
  and authentication requirement; cookie-based sessions are declared as the
  `sessionCookie` security scheme, and public endpoints are marked as such.
- The raw specification is available at `/docs/json` (and `/docs/yaml`) for
  client code generation or import into other tools.
- Documentation is OpenAPI metadata only — Fastify's runtime validation and
  serialization are untouched, so the docs can never alter API behavior. A
  regression test (`backend/test/docs.test.ts`) walks real responses against
  the published schemas to keep the two in sync, and verifies that no
  configured secret ever appears in the spec.
- Operators can turn the docs off per instance with `DOCS_ENABLED=false`
  (the API itself keeps working; see `.env.example`).

The browser suite covers the UI end to end as well: `tests/e2e/21-openapi-docs.test.js`
loads `/docs` through the reverse proxy and checks the full endpoint inventory renders.

### Frontend

The frontend is built with Vite and served by the application container in the recommended setup. For local development:

```bash
cd frontend
npm ci
npm run build
npm run dev
```

If the frontend is run separately, configure its API base/proxy to point to the backend. The frontend's `server.js` documents the local serving behavior.

### Browser end-to-end tests

Install test dependencies and the Playwright browser if needed:

```bash
cd tests
npm ci
npx playwright install chromium
```

Run the suite against a running test instance:

```bash
BASE_URL=http://127.0.0.1:8080 npm test
```

The suite is split into independent journey files (`tests/e2e/*.test.js`) that run
in parallel (up to 4 at a time). Each file launches its own isolated Chromium
instance and registers its own timestamped test accounts, except
`01-alice-core-journey.test.js`, whose journeys 1–9 form one continuous story in
a single browser. Shared helpers — browser launch, screenshot directory and the
in-memory ZIP builder — live in `tests/e2e/_helpers.js`.

Set `BASE_URL` to the URL of the instance under test. The suite creates and modifies test accounts and notes. **Do not point it at a production instance or a database containing real user data.**

## Configuration

Create a local `.env` file from `.env.example`. Available Docker Compose settings:

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `COOKIE_SECRET` | Yes | None | A unique, random secret used to sign session cookies. Use at least 32 characters and keep it private. |
| `AI_CREDENTIAL_ENCRYPTION_KEY` | No (needed for the AI assistant) | None | Master secret encrypting user-supplied AI provider keys at rest. Generate with `openssl rand -hex 32`. Without it, note-taking works but AI credentials are disabled. |
| `PORT` | No | `8080` | Host port published for the web interface. The application listens on port 8080 inside the container. |

The Compose service configures `DATABASE_PATH=/app/data/pocket_diary.db` and the internal backend port automatically. Do not expose the database file publicly.

## Data and file storage

Docker Compose creates a named volume called `pocket_diary_data` and mounts it at `/app/data`. This directory contains the SQLite database (`pocket_diary.db`), attachment files (`/app/data/attachments`), SQLite snapshots (`/app/data/backups`), and per-user isolated Antigravity CLI credential homes & sandbox directories (`/app/data/agy-homes`, `/app/data/agy-sandbox`).

- Keep the volume persistent when upgrading or recreating the container.
- Back up the database and attachments together, using a consistent backup procedure.
- Restrict filesystem and backup access because notes and uploaded files may contain private information.
- The repository ignores local data, environment files, dependency folders, and build artifacts to reduce the risk of committing private or generated content.

## Backup and restore

The backend takes automatic online snapshots of the SQLite database (default every
24 hours, newest 7 kept) into `/app/data/backups`. When `BACKUP_REPLICATION_DIR` is
configured and mounted, every fresh snapshot is also copied to that off-volume
location with its own retention (`BACKUP_REPLICATION_RETENTION`). Account Settings →
Backups shows the last snapshot time and the replication state.

### Full restore procedure (tested in `backend/test/backup.test.ts`)

1. Stop the application so no new writes race the restore:

   ```bash
   docker compose stop pocket-diary
   ```

2. Copy the newest snapshot out of the data volume to a working file:

   ```bash
   docker run --rm -v pocket_diary_data:/data -v "$PWD":/out debian:bookworm-slim \
     sh -c 'cp /data/backups/$(ls -t /data/backups | head -1) /out/restored.db'
   ```

3. Replace the live database with the snapshot (keep the original aside):

   ```bash
   docker run --rm -v pocket_diary_data:/data -v "$PWD":/out debian:bookworm-slim \
     sh -c "mv /data/pocket_diary.db /data/pocket_diary.db.pre-restore && cp /out/restored.db /data/pocket_diary.db && rm -f /data/pocket_diary.db-wal /data/pocket_diary.db-shm"
   ```

4. Restart and verify: notes are back, and the health endpoint responds.

   ```bash
   docker compose up -d pocket-diary
   curl -f http://localhost:8080/health
   ```
Snapshots are consistent SQLite backups; the automated test restores one, runs
`PRAGMA integrity_check`, and confirms the data round-trips. If attachments matter,
back up `/app/data/attachments` alongside the database volume.

## Security notes

See [SECURITY.md](./SECURITY.md) for vulnerability reporting instructions, supported versions, and the full security model.

- Use a long, random `COOKIE_SECRET` and keep it out of source control.
- Serve the application behind HTTPS when it is accessible outside a trusted local network.
- Keep Docker, Node.js, and npm dependencies updated.
- Use least-privilege accounts and restrict access to the host, data volume, and backups.
- Review authorization, upload validation, session settings, and deployment configuration before exposing the service publicly.
- Make and test backups before upgrades or schema changes.

This documentation is not a security certification. Review the implementation and deployment for your threat model before relying on it for sensitive data.

## Known limitations

- This deployment is a **self-hosted community edition**: every feature is
  enabled and there is no billing backend or paid tier.
- Pocket Diary account authentication is email/password with session cookies (social/OAuth provider sign-in is not used for app login; optional Google OAuth via Antigravity CLI is scoped strictly to the AI provider connection).
- Password recovery requires SMTP (`SMTP_HOST`) to be configured so reset
  emails can be delivered. Without SMTP, users should ask the instance
  administrator for help (the first registered account is the instance admin).
- Email reminders and browser push require SMTP / VAPID configuration; without
  them, reminders surface as in-app notifications while the app is open.
- Reminder emails format times in the user's browser timezone (sent on sign-in
  and stored per user); previously they always rendered in the server's (UTC).
- Reminders only notify the user who set them — never the whole workspace.
- Google Keep imports convert titles, text, checklists, labels, and inline
  images, and honor the per-note `Note.json` metadata from Takeout: note color,
  pinned and archived state are restored, and notes from the Keep trash are
  skipped (imported notes count is reported accordingly).
- The notes grid paginates 100 notes at a time via a "Load more" control; very
  large workspaces load incrementally rather than all at once.
- Attachment storage is local to the application data volume. Object storage and per-workspace quota management are not configured by default.
- **Translation sync helper (`lang-sync.sh` / `scripts/free-translator.mjs`):** Uses unofficial, undocumented public Google Translate GTX and Bing Translator web endpoints (with MyMemory fallback) so contributors can draft translations without API keys. Those unofficial endpoints can rate-limit, change format, or stop working without notice and are strictly for local developer tooling (not production runtime). Machine-generated Japanese (and any other locale) **must be reviewed by a human** before release for natural phrasing, tone, and UI label accuracy.
- This project is under active development; behavior and APIs can change between revisions.

### Operational limits and horizontal scaling (ARCH-02)

The application intentionally runs as a **single active instance**:

- **SQLite (WAL mode) is embedded in the application container.** Spreading
  traffic across replicas that share one database file will corrupt it or
  deadlock on `SQLITE_BUSY` locks. Do **not** scale this service with multiple
  replicas against the same data volume.
- **Attachments are stored on the container filesystem** (`/app/data/attachments`),
  so uploads and downloads must hit the same node that owns the data volume.
- Use a single container (as provided by `docker-compose.yml`) and scale
  vertically: SQLite in WAL mode comfortably serves small teams and personal
  instances with thousands of notes.
- For high availability, rely on the **backup scheduler with off-host
  replication** (`BACKUP_REPLICATION_DIR`) and container restart policy, not on
  replica count. See [Backup and restore](#backup-and-restore).
- If you later need multi-node horizontal scaling, the migration path is:
  1. Swap the Drizzle SQLite adapter for the PostgreSQL adapter.
  2. Move attachment storage to S3/MinIO-compatible object storage.
  3. Run multiple stateless app replicas behind a load balancer.
  These changes are deliberate non-goals of the current self-hosted edition.

## Contributing

Contributions, bug reports, and improvement suggestions are welcome.

1. Fork the repository and create a focused branch.
2. Make the change and add or update tests where appropriate.
3. Run `npm test` in `backend/` and the relevant browser tests in `tests/`.
4. Open a pull request describing the change, rationale, and verification performed.

Please do not include credentials, real user data, database files, uploaded private attachments, or environment files in issues or pull requests.

## License

This project is licensed under the MIT License. See [LICENSE](./LICENSE) for the full text.
