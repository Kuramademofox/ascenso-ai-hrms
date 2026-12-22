'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./auth');

// On serverless hosts like Vercel (/var/task is read-only), write SQLite & uploads to /tmp
const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DATA_DIR = process.env.DATA_DIR || (IS_SERVERLESS ? path.join(os.tmpdir(), 'ascenso-data') : path.join(__dirname, '..', 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_PATH = path.join(DATA_DIR, 'ascenso.db');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('candidate', 'recruiter', 'admin')),
      approval_status TEXT NOT NULL DEFAULT 'Approved',
      title TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      location TEXT DEFAULT '',
      experience_years REAL DEFAULT 0,
      skills TEXT DEFAULT '',
      linkedin_url TEXT DEFAULT '',
      two_fa_enabled INTEGER NOT NULL DEFAULT 0,
      two_fa_secret TEXT DEFAULT '',
      two_fa_pending_secret TEXT DEFAULT '',
      two_fa_backup_codes TEXT DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      user_agent TEXT DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS two_fa_challenges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      challenge_token_hash TEXT NOT NULL UNIQUE,
      email_otp_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      otp_hash TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      department TEXT NOT NULL,
      location TEXT NOT NULL,
      employment_type TEXT NOT NULL DEFAULT 'Full-Time',
      experience_label TEXT NOT NULL,
      compensation TEXT NOT NULL DEFAULT 'Undisclosed',
      status TEXT NOT NULL DEFAULT 'Open' CHECK(status IN ('Open', 'Closed')),
      description TEXT NOT NULL,
      responsibilities TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL,
      user_id INTEGER,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT NOT NULL,
      experience_years REAL NOT NULL DEFAULT 0,
      current_company TEXT DEFAULT '',
      current_location TEXT DEFAULT '',
      notice_period TEXT DEFAULT '30 Days',
      expected_ctc TEXT DEFAULT '',
      work_mode TEXT DEFAULT 'Hybrid',
      linkedin_url TEXT DEFAULT '',
      cover_note TEXT DEFAULT '',
      resume_original_name TEXT DEFAULT '',
      resume_stored_name TEXT DEFAULT '',
      resume_text TEXT DEFAULT '',
      ats_score INTEGER NOT NULL DEFAULT 0,
      ats_breakdown_json TEXT DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'Applied' CHECK(status IN ('Applied', 'Shortlisted', 'Interview', 'Offered', 'Rejected')),
      added_by_recruiter INTEGER NOT NULL DEFAULT 0,
      added_by_user_id INTEGER,
      custom_role TEXT DEFAULT '',
      custom_jd TEXT DEFAULT '',
      applied_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS interviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      scheduled_for_ist TEXT NOT NULL,
      round_name TEXT NOT NULL,
      meeting_mode TEXT NOT NULL DEFAULT 'Google Meet',
      meeting_link TEXT DEFAULT '',
      interviewer TEXT NOT NULL,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_name TEXT NOT NULL,
      department TEXT NOT NULL,
      work_date TEXT NOT NULL,
      check_in_ist TEXT NOT NULL,
      check_out_ist TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Present',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient_role TEXT NOT NULL DEFAULT 'admin',
      type TEXT NOT NULL DEFAULT 'info',
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      related_user_id INTEGER,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Safe migration: upgrade users.role CHECK constraint to include 'admin' if needed
  const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()?.sql || '';
  if (usersSql && !usersSql.includes("'admin'")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN TRANSACTION;');
    db.exec(`
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('candidate', 'recruiter', 'admin')),
      approval_status TEXT NOT NULL DEFAULT 'Approved',
        title TEXT DEFAULT '',
        phone TEXT DEFAULT '',
        location TEXT DEFAULT '',
        experience_years REAL DEFAULT 0,
        skills TEXT DEFAULT '',
        linkedin_url TEXT DEFAULT '',
        two_fa_enabled INTEGER NOT NULL DEFAULT 0,
        two_fa_secret TEXT DEFAULT '',
        two_fa_pending_secret TEXT DEFAULT '',
        two_fa_backup_codes TEXT DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO users_new SELECT * FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);
    db.exec('COMMIT;');
    db.exec('PRAGMA foreign_keys = ON;');
  }

  // Safe migrations for existing SQLite databases
  const appCols = db.prepare('PRAGMA table_info(applications)').all().map((c) => c.name);
  if (!appCols.includes('added_by_recruiter')) {
    db.exec('ALTER TABLE applications ADD COLUMN added_by_recruiter INTEGER NOT NULL DEFAULT 0;');
  }
  if (!appCols.includes('added_by_user_id')) {
    db.exec('ALTER TABLE applications ADD COLUMN added_by_user_id INTEGER;');
  }
  if (!appCols.includes('custom_jd')) {
    db.exec("ALTER TABLE applications ADD COLUMN custom_jd TEXT DEFAULT '';");
  }
  if (!appCols.includes('custom_role')) {
    db.exec("ALTER TABLE applications ADD COLUMN custom_role TEXT DEFAULT '';");
  }
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!userCols.includes('approval_status')) {
    db.exec("ALTER TABLE users ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'Approved';");
  }
}

function seedDatabase() {
  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
  if (userCount === 0) {
    const insertUser = db.prepare(`
      INSERT INTO users (full_name, email, password_hash, role, title, phone, location, experience_years, skills, linkedin_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertUser.run(
      'Ananya Sharma',
      'ananya.sharma@ascensoai.com',
      hashPassword('Candidate@2026'),
      'candidate',
      'Senior Frontend Engineer',
      '+91 98450 22341',
      'Bengaluru, India',
      5,
      'React, TypeScript, Next.js, Tailwind CSS, REST APIs, State Management, Automated Testing',
      'https://linkedin.com/in/ananya-sharma'
    );

    insertUser.run(
      'Vikram Nair',
      'vikram.nair@ascensoai.com',
      hashPassword('Recruiter@2026'),
      'recruiter',
      'Lead Technical Recruiter',
      '+91 80 4123 7891',
      'Bengaluru, India',
      8,
      'Technical Recruiting, HRMS, ATS Pipeline, Talent Analytics',
      'https://linkedin.com/in/vikram-nair'
    );
  }

  // Ensure seeded Admin account exists (also added for existing DBs)
  const existingAdmin = db.prepare("SELECT id FROM users WHERE email = 'admin@ascensoai.com'").get();
  if (!existingAdmin) {
    db.prepare(`
      INSERT INTO users (full_name, email, password_hash, role, title, phone, location, experience_years, skills, linkedin_url)
      VALUES (?, ?, ?, 'admin', ?, ?, ?, ?, ?, ?)
    `).run(
      'Asha Rao',
      'admin@ascensoai.com',
      hashPassword('Admin@2026'),
      'System Administrator',
      '+91 80 4123 7800',
      'Bengaluru, India',
      10,
      'HRMS Governance, Job Management, RBAC Security',
      ''
    );
  }

  const jobCount = db.prepare('SELECT COUNT(*) as count FROM jobs').get().count;
  if (jobCount === 0) {
    const insertJob = db.prepare(`
      INSERT INTO jobs (job_code, title, department, location, employment_type, experience_label, compensation, status, description, responsibilities)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?)
    `);

    const jobs = [
      [
        'ENG-2026-01',
        'Senior React Engineer',
        'Engineering',
        'Bengaluru (Hybrid)',
        'Full-Time',
        '4+ Years',
        'Undisclosed',
        'Lead frontend architecture using React, TypeScript, Next.js, Tailwind CSS, REST APIs, state management, automated testing, and responsive UI architecture.',
        'Collaborate with product, AI, and design teams to ship accessible interfaces.|Write clean, maintainable TypeScript with automated test coverage (Jest/Playwright).|Lead code reviews, mentor engineers, and optimize Core Web Vitals.'
      ],
      [
        'AI-2026-02',
        'Applied NLP & ML Engineer',
        'AI & Data Science',
        'Bengaluru (Hybrid)',
        'Full-Time',
        '3+ Years',
        'Undisclosed',
        'Build explainable resume parsing and semantic matching pipelines using Python, PyTorch, Transformers, NLP, FastAPI, vector search, and MLOps.',
        'Design deterministic and ML-backed ranking models for resume-to-JD evaluation.|Deploy low-latency FastAPI inference services with automated evaluation.|Partner with recruiters to audit fairness and eliminate bias.'
      ],
      [
        'DES-2026-03',
        'Product Designer — HRMS',
        'Product Design',
        'Hyderabad (Hybrid)',
        'Full-Time',
        '3+ Years',
        'Undisclosed',
        'Craft intuitive enterprise HRMS workflows using Figma, design systems, usability research, interactive prototypes, and accessibility standards.',
        'Own end-to-end UX from discovery workshops to production design QA.|Maintain and expand the ASCENSO AI component design system.|Conduct usability testing with candidates and HR operations teams.'
      ],
      [
        'ENG-2026-04',
        'Backend Node.js Architect',
        'Engineering',
        'Remote / India',
        'Full-Time',
        '6+ Years',
        'Undisclosed',
        'Architect scalable multi-tenant HRMS services with Node.js, TypeScript, PostgreSQL, Redis, microservices, REST/GraphQL APIs, AWS, and CI/CD.',
        'Design resilient API gateways, role-based access control, and audit logging.|Mentor backend teams on database indexing, caching, and observability.|Drive zero-downtime release engineering and security hardening.'
      ],
      [
        'TAL-2026-05',
        'Technical Recruiter',
        'People Operations',
        'Bengaluru (Onsite)',
        'Full-Time',
        '2+ Years',
        'Undisclosed',
        'Partner with hiring managers across recruitment, sourcing, stakeholder management, onboarding, and HRMS analytics to close engineering and AI roles.',
        'Manage full-cycle technical hiring with structured scorecards.|Deliver responsive candidate communication from screen to offer.|Track pipeline velocity and diversity metrics inside the ATS.'
      ],
      [
        'QA-2026-06',
        'QA Automation Lead',
        'Quality Engineering',
        'Pune (Hybrid)',
        'Full-Time',
        '5+ Years',
        'Undisclosed',
        'Lead automated testing initiatives using Playwright, Cypress, API testing, CI/CD integration, performance benchmarking, and security regression suites.',
        'Architect maintainable end-to-end test frameworks across web portals.|Define release quality gates and defect triage workflows.|Mentor QA engineers in automation best practices.'
      ],
      [
        'ANA-2026-07',
        'People Analytics Specialist',
        'People Operations',
        'Remote / India',
        'Full-Time',
        '3+ Years',
        'Undisclosed',
        'Transform HRMS attendance, pipeline, and retention data into executive insights using SQL, Python, analytics dashboards, and stakeholder management.',
        'Build workforce planning and hiring funnel dashboards.|Ensure data quality across attendance logs and candidate records.|Present quarterly talent intelligence insights to leadership.'
      ],
      [
        'INF-2026-08',
        'Cloud & DevOps Engineer',
        'Infrastructure',
        'Bengaluru (Hybrid)',
        'Full-Time',
        '4+ Years',
        'Undisclosed',
        'Scale cloud infrastructure and deployments with AWS, Docker, Kubernetes, Terraform, CI/CD, security monitoring, and PostgreSQL reliability.',
        'Automate infrastructure provisioning with Terraform and GitOps.|Harden secrets management, TLS, and zero-trust network access.|Maintain high-availability monitoring and disaster recovery drills.'
      ]
    ];

    for (const j of jobs) insertJob.run(...j);
  }

  const appCount = db.prepare('SELECT COUNT(*) as count FROM applications').get().count;
  if (appCount === 0) {
    const ananya = db.prepare('SELECT id FROM users WHERE email = ?').get('ananya.sharma@ascensoai.com');
    const getJob = db.prepare('SELECT id FROM jobs WHERE job_code = ?');
    const insertApp = db.prepare(`
      INSERT INTO applications (
        job_id, user_id, full_name, email, phone, experience_years,
        current_company, current_location, notice_period, expected_ctc, work_mode,
        linkedin_url, cover_note, resume_original_name, ats_score, ats_breakdown_json, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const seedApps = [
      [
        getJob.get('ENG-2026-01').id, ananya.id, 'Ananya Sharma', 'ananya.sharma@ascensoai.com',
        '+91 98450 22341', 5, 'CloudScale Labs', 'Bengaluru', '30 Days', '₹28 LPA', 'Hybrid',
        'https://linkedin.com/in/ananya-sharma', 'Excited to lead scalable React & TypeScript architecture for ASCENSO AI.',
        'ananya_sharma_resume.pdf', 88,
        JSON.stringify({ keywords: 36, sections: 25, experience: 15, readability: 12 }), 'Interview'
      ],
      [
        getJob.get('AI-2026-02').id, null, 'Rohan Verma', 'rohan.verma@example.com',
        '+91 99100 44120', 4, 'VectorMind AI', 'Gurugram', 'Immediate', '₹30 LPA', 'Hybrid',
        'https://linkedin.com/in/rohan-verma', 'Focused on explainable NLP ranking pipelines and FastAPI deployment.',
        'rohan_verma_cv.pdf', 84,
        JSON.stringify({ keywords: 34, sections: 24, experience: 14, readability: 12 }), 'Shortlisted'
      ],
      [
        getJob.get('DES-2026-03').id, null, 'Meera Iyer', 'meera.iyer@example.com',
        '+91 98220 77814', 4, 'WorkFlow Studio', 'Hyderabad', '30 Days', '₹22 LPA', 'Hybrid',
        'https://linkedin.com/in/meera-iyer', 'Passionate about accessible enterprise design systems.',
        'meera_iyer_portfolio.pdf', 79,
        JSON.stringify({ keywords: 31, sections: 22, experience: 14, readability: 12 }), 'Applied'
      ],
      [
        getJob.get('ENG-2026-04').id, null, 'Karthik Reddy', 'karthik.reddy@example.com',
        '+91 97011 88432', 7, 'NovaFin Systems', 'Hyderabad', '60 Days', '₹42 LPA', 'Remote',
        'https://linkedin.com/in/karthik-reddy', 'Extensive experience with multi-tenant Node.js and PostgreSQL platforms.',
        'karthik_reddy_arch.pdf', 91,
        JSON.stringify({ keywords: 37, sections: 25, experience: 17, readability: 12 }), 'Shortlisted'
      ],
      [
        getJob.get('TAL-2026-05').id, null, 'Sneha Kulkarni', 'sneha.kulkarni@example.com',
        '+91 98801 33902', 3, 'HirePulse India', 'Bengaluru', '15 Days', '₹14 LPA', 'Onsite',
        'https://linkedin.com/in/sneha-kulkarni', 'Built technical hiring pipelines for AI and SaaS startups.',
        'sneha_kulkarni_hr.pdf', 82,
        JSON.stringify({ keywords: 33, sections: 23, experience: 14, readability: 12 }), 'Interview'
      ]
    ];

    for (const a of seedApps) insertApp.run(...a);

    const ananyaApp = db.prepare('SELECT id FROM applications WHERE email = ?').get('ananya.sharma@ascensoai.com');
    if (ananyaApp) {
      db.prepare(`
        INSERT INTO interviews (application_id, scheduled_for_ist, round_name, meeting_mode, meeting_link, interviewer, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        ananyaApp.id,
        '2026-12-26 11:00 AM IST',
        'Technical Architecture Round',
        'Google Meet',
        'https://meet.google.com/asc-enzo-hrms',
        'Vikram Nair & Frontend Lead',
        'Focus on React 19, TypeScript architecture, performance tuning, and live component design.'
      );
    }
  }

  const logCount = db.prepare('SELECT COUNT(*) as count FROM attendance_logs').get().count;
  if (logCount === 0) {
    const insertLog = db.prepare(`
      INSERT INTO attendance_logs (employee_name, department, work_date, check_in_ist, check_out_ist, status, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertLog.run('Vikram Nair', 'Talent Acquisition', '2026-12-22', '09:14 AM IST', '', 'Present', 'Bengaluru HQ');
    insertLog.run('Priya Menon', 'Engineering', '2026-12-22', '09:32 AM IST', '', 'Present', 'Remote — Synced IST');
    insertLog.run('Arjun Rao', 'AI & Data Science', '2026-12-22', '10:05 AM IST', '', 'Late', 'Outer Ring Road traffic');
    insertLog.run('Divya Patel', 'Product Design', '2026-12-22', '09:20 AM IST', '06:15 PM IST', 'Completed', 'Hyderabad Hybrid');
    insertLog.run('Karan Joshi', 'Infrastructure', '2026-12-22', '09:02 AM IST', '', 'Present', 'On-call rotation');
  }

  // Ensure every seeded application has a real downloadable resume file on disk
  const missingFiles = db.prepare(`
    SELECT a.id, a.full_name, a.email, a.phone, a.experience_years, a.current_company, a.current_location, a.cover_note, a.resume_original_name, j.title as job_title
    FROM applications a
    JOIN jobs j ON j.id = a.job_id
    WHERE a.resume_stored_name = '' OR a.resume_stored_name IS NULL
  `).all();

  const updateResumeStmt = db.prepare('UPDATE applications SET resume_original_name = ?, resume_stored_name = ? WHERE id = ?');
  for (const row of missingFiles) {
    const safeSlug = row.full_name.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const origName = row.resume_original_name ? row.resume_original_name.replace(/\.pdf$/i, '.txt') : `${safeSlug}_resume.txt`;
    const storedName = `seed_${row.id}_${safeSlug}_resume.txt`;
    const fullPath = path.join(UPLOAD_DIR, storedName);
    if (!fs.existsSync(fullPath)) {
      fs.writeFileSync(
        fullPath,
        `${row.full_name}\nEmail: ${row.email}\nPhone: ${row.phone}\nLocation: ${row.current_location || 'India'}\n\nTarget Role: ${row.job_title}\nCurrent Company: ${row.current_company || '—'}\nTotal Experience: ${row.experience_years} years\n\nSummary:\n${row.cover_note || 'Experienced professional applying to ASCENSO AI.'}\n`,
        'utf8'
      );
    }
    updateResumeStmt.run(origName, storedName, row.id);
  }
}

initSchema();
seedDatabase();

module.exports = { db, DB_PATH, UPLOAD_DIR };
