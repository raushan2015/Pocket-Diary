# Security Policy

## Supported Versions

Pocket Diary is an actively developed, MIT-licensed self-hosted application.
Security fixes are applied to the `main` branch and included in subsequent
releases.

| Version / Branch | Supported |
| ---------------- | --------- |
| `main` (latest)  | Yes       |
| Older commits    | No — please update to `main` |

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

To report a security issue privately:

1. Use GitHub's **Private Vulnerability Reporting** ("Security" tab →
   "Report a vulnerability") on
   [github.com/raushan2015/Pocket-Diary](https://github.com/raushan2015/Pocket-Diary/security/advisories/new)
   if enabled on the repository.
2. If private advisories are unavailable, contact the repository maintainer
   directly via the email listed on their GitHub profile and include
   `[SECURITY] Pocket Diary` in the subject line.

Please include:

- A clear description of the vulnerability and its potential impact.
- Step-by-step reproduction instructions or a minimal proof of concept.
- Affected files, endpoints, or deployment configurations (for example,
  Docker Compose vs. local dev).
- Any suggested fix or mitigation if you have one.

### Response Expectations

- **Acknowledgement:** within 7 days.
- **Triage & fix plan:** best-effort on maintainer availability; critical issues
  (auth bypass, cross-tenant data leak, RCE, unauthorized AI data exfiltration
  or destructive actions) are prioritized first.
- **Disclosure:** please allow reasonable time for a fix before public
  disclosure.

## Scope & Security Model

Key security invariants enforced by Pocket Diary include:

- **Workspace tenant isolation & RBAC:** every workspace query is scoped to an
  authenticated member's role (`owner`, `admin`, `editor`, `viewer`).
- **Session & credential hygiene:** session cookies are `HttpOnly` and stored
  server-side as SHA-256 hashes; BYOK AI API keys are encrypted at rest with
  AES-256-GCM and never returned to the browser.
- **AI assistant privacy & confirmation boundaries:**
  - Full Control defaults to **off**.
  - Notes marked `never share` (`blocked`) are never sent to AI providers.
  - Notes marked `only when I ask` (`current_only`) withhold bodies **and**
    metadata (titles, tags, reminder locations) until an explicit, short-lived
    grant is issued by the user.
  - Destructive and privilege-changing actions (permanent note deletion,
    emptying Trash, removing members, transferring ownership, leaving a
    workspace, deleting attachments, creating workspace invitations, and
    changing member roles) require an explicit UI confirmation click and
    re-verify permissions at approval time.
  - AI assistant replies never load remote `http(s)` images automatically, and
    `link_preview` only fetches URLs explicitly typed by the user.
- **Strict CSP & self-hosted assets:** scripts are locked to `'self'`, fonts
  are self-hosted (no third-party font CDNs), and Markdown rendering passes
  through an allow-list sanitizer.

## Deployment Recommendations

- Set strong, unique `COOKIE_SECRET` and `AI_CREDENTIAL_ENCRYPTION_KEY` values
  outside source control.
- Terminate TLS (HTTPS) in front of Pocket Diary when exposed beyond
  `localhost` or a trusted private network, and keep `COOKIE_SECURE=true`.
- Keep Node.js, Docker base images, and npm dependencies up to date.
- Run a single active instance against the SQLite data volume and enable
  regular backups (`BACKUP_REPLICATION_DIR`).
