# ASCENSO AI — Full-Stack HRMS & Talent Portal

A fully functional full-stack web application built with **zero external npm dependencies** using Node.js 22+ built-in `node:http`, `node:crypto`, and **`node:sqlite`**.

## Quick Start

```powershell
cd C:\Users\pc\.gemini\antigravity\scratch\ascenso-ai
node server.js
```

Then open **http://localhost:3000**

## Seeded Test Accounts (stored hashed in SQLite)
- **Candidate:** `ananya.sharma@ascensoai.com` / `Candidate@2026`
- **Recruiter:** `vikram.nair@ascensoai.com` / `Recruiter@2026`

## Pages Included
- `/` — Landing page with live DB stats, featured open positions, and server-side ATS Resume Analyzer
- `/careers.html` — Searchable/filterable open positions & enhanced application form with real resume upload
- `/candidate-login.html` — Candidate Sign In, Registration, **Forgot Password** reset, and **2-Step Authentication (2FA)** challenge
- `/recruiter-login.html` — Recruiter Sign In, **Forgot Password** reset, and **2-Step Authentication (2FA)** challenge
- `/candidate-dashboard.html` — My Applications, My Interviews, Profile Editor, Resume & ATS Checker, and **Security (2FA + Backup Codes + Sessions)**
- `/recruiter-dashboard.html` — Overview KPIs, Applications management (status updates, interview scheduling, resume downloads, CSV export), Job Postings CRUD, Attendance Log (IST), ATS Bulk Analyzer, and **Security (2FA)**

## How the Database Is Stored
- **Local Development / Single-Server:** Stored automatically in **`data/ascenso.db`** (SQLite with WAL mode & foreign keys enabled). Uploaded resumes are stored in **`data/uploads/`** and only downloadable by the owning candidate or a recruiter.
- **Inspecting the DB:** Open `data/ascenso.db` using DB Browser for SQLite, DBeaver, or `sqlite3 data/ascenso.db`.
- **Backing up:** Copy `data/ascenso.db` and `data/uploads/` to a secure backup location.
- **Production Cloud Deployment:** For serverless/multi-server hosting (Vercel, Railway, Render), swap `lib/db.js` to **PostgreSQL** (Supabase / Neon / RDS) and store uploaded resumes in **S3 / Cloudflare R2 / Supabase Storage**, plus wire `SMTP_HOST` (Resend / SendGrid / SES) so Forgot Password & 2FA Email OTP codes are delivered by real email instead of printed to the server console.
