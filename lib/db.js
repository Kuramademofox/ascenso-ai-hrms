'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hashPassword } = require('./auth');

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DATA_DIR = process.env.DATA_DIR || (IS_SERVERLESS ? path.join(os.tmpdir(), 'ascenso-data') : path.join(__dirname, '..', 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_PATH = path.join(DATA_DIR, 'ascenso.db');

const RAW_TURSO_URL = (process.env.TURSO_DATABASE_URL || '').trim();
const TURSO_AUTH_TOKEN = (process.env.TURSO_AUTH_TOKEN || '').trim();
const USE_TURSO = Boolean(RAW_TURSO_URL && TURSO_AUTH_TOKEN);
const TURSO_HTTP_URL = RAW_TURSO_URL.replace(/^libsql:\/\//i, 'https://').replace(/\/+$/, '');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ---------------- Turso Hrana HTTP v2 Pipeline Helpers ----------------
function toTursoArg(val) {
  if (val === undefined || val === null) return { type: 'null' };
  if (typeof val === 'boolean') return { type: 'integer', value: val ? '1' : '0' };
  if (typeof val === 'number') {
    if (Number.isInteger(val)) return { type: 'integer', value: String(val) };
    if (Number.isFinite(val)) return { type: 'float', value: val };
    return { type: 'null' };
  }
  return { type: 'text', value: String(val) };
}

function fromTursoValue(cell) {
  if (!cell || cell.type === 'null') return null;
  if (cell.type === 'integer') return Number(cell.value);
  if (cell.type === 'float') return Number(cell.value);
  return cell.value;
}

async function tursoPipeline(statements) {
  const requests = statements.map((s) => ({
    type: 'execute',
    stmt: {
      sql: s.sql,
      args: (s.args || []).map(toTursoArg),
    },
  }));
  requests.push({ type: 'close' });

  const res = await fetch(`${TURSO_HTTP_URL}/v2/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TURSO_AUTH_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ requests }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Turso HTTP error ${res.status}: ${errText}`);
  }

  const data = await res.json();
  return data.results.slice(0, statements.length).map((r) => {
    if (r.type === 'error') {
      throw new Error(`Turso SQL error: ${r.error?.message || JSON.stringify(r.error)}`);
    }
    const result = r.response?.result || {};
    const cols = (result.cols || []).map((c) => c.name);
    const rows = (result.rows || []).map((row) => {
      const obj = {};
      cols.forEach((col, i) => {
        obj[col] = fromTursoValue(row[i]);
      });
      return obj;
    });
    return {
      rows,
      changes: Number(result.affected_row_count || 0),
      lastInsertRowid: result.last_insert_rowid != null ? Number(result.last_insert_rowid) : 0,
    };
  });
}

// ---------------- Unified Async DB Client (Turso or local node:sqlite) ----------------
let localSqlite = null;
if (!USE_TURSO) {
  const { DatabaseSync } = require('node:sqlite');
  localSqlite = new DatabaseSync(DB_PATH);
  localSqlite.exec('PRAGMA journal_mode = WAL;');
  localSqlite.exec('PRAGMA foreign_keys = ON;');
}

const db = {
  isTurso: USE_TURSO,
  engineName: USE_TURSO ? 'Turso (libSQL Cloud)' : 'SQLite (Local)',

  // Execute multiple parameterized statements in ONE HTTPS round-trip on Turso
  async batch(statements) {
    if (!statements.length) return [];
    if (USE_TURSO) {
      return tursoPipeline(statements);
    }
    return statements.map((s) => {
      const stmt = localSqlite.prepare(s.sql);
      if (/^\s*(SELECT|PRAGMA)/i.test(s.sql)) {
        return { rows: stmt.all(...(s.args || [])), changes: 0, lastInsertRowid: 0 };
      }
      const r = stmt.run(...(s.args || []));
      return { rows: [], changes: Number(r.changes || 0), lastInsertRowid: Number(r.lastInsertRowid || 0) };
    });
  },

  async exec(sql) {
    if (USE_TURSO) {
      const parts = sql
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !s.startsWith('--'));
      if (!parts.length) return;
      await tursoPipeline(parts.map((p) => ({ sql: p, args: [] })));
      return;
    }
    localSqlite.exec(sql);
  },

  prepare(sql) {
    return {
      async get(...args) {
        if (USE_TURSO) {
          const [res] = await tursoPipeline([{ sql, args }]);
          return res.rows[0];
        }
        return localSqlite.prepare(sql).get(...args);
      },
      async all(...args) {
        if (USE_TURSO) {
          const [res] = await tursoPipeline([{ sql, args }]);
          return res.rows;
        }
        return localSqlite.prepare(sql).all(...args);
      },
      async run(...args) {
        if (USE_TURSO) {
          const [res] = await tursoPipeline([{ sql, args }]);
          return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
        }
        return localSqlite.prepare(sql).run(...args);
      },
    };
  },
};

// ---------------- Schema & Migrations ----------------
async function initSchema() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('candidate', 'recruiter', 'co_admin', 'admin')),
      approval_status TEXT NOT NULL DEFAULT 'Approved',
      hrms_access INTEGER NOT NULL DEFAULT 1,
      title TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      location TEXT DEFAULT '',
      address TEXT DEFAULT '',
      city TEXT DEFAULT '',
      state TEXT DEFAULT '',
      pincode TEXT DEFAULT '',
      education TEXT DEFAULT '',
      professional_experience TEXT DEFAULT '',
      job_titles TEXT DEFAULT '',
      visa_status TEXT DEFAULT '',
      ssn_encrypted TEXT DEFAULT '',
      ssn_last4 TEXT DEFAULT '',
      assigned_recruiter_id INTEGER,
      assigned_at TEXT DEFAULT '',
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
      job_id INTEGER,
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
      resume_data_base64 TEXT DEFAULT '',
      resume_drive_url TEXT DEFAULT '',
      ats_score INTEGER NOT NULL DEFAULT 0,
      ats_breakdown_json TEXT DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'Applied' CHECK(status IN ('Applied', 'Shortlisted', 'Interview', 'Offered', 'Rejected')),
      added_by_recruiter INTEGER NOT NULL DEFAULT 0,
      added_by_user_id INTEGER,
      custom_role TEXT DEFAULT '',
      custom_jd TEXT DEFAULT '',
      applied_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE SET NULL,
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

    CREATE TABLE IF NOT EXISTS auth_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      session_id INTEGER,
      email TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL,
      user_agent TEXT DEFAULT '',
      login_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      logout_at TEXT DEFAULT '',
      duration_seconds INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Logged Out', 'Revoked')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS hrms_shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      employee_name TEXT NOT NULL,
      email TEXT NOT NULL,
      department TEXT DEFAULT 'Recruitment',
      work_date TEXT NOT NULL,
      login_at TEXT NOT NULL DEFAULT (datetime('now')),
      login_ist TEXT NOT NULL,
      logout_at TEXT DEFAULT '',
      logout_ist TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Working' CHECK(status IN ('Working', 'On Break', 'Logged Out')),
      total_break_seconds INTEGER NOT NULL DEFAULT 0,
      net_work_seconds INTEGER NOT NULL DEFAULT 0,
      notes TEXT DEFAULT '',
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS hrms_breaks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      shift_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      break_start_at TEXT NOT NULL DEFAULT (datetime('now')),
      break_start_ist TEXT NOT NULL,
      break_end_at TEXT DEFAULT '',
      break_end_ist TEXT DEFAULT '',
      duration_seconds INTEGER NOT NULL DEFAULT 0,
      reason TEXT DEFAULT 'Short Break',
      FOREIGN KEY (shift_id) REFERENCES hrms_shifts(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS hrms_leaves (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      employee_name TEXT NOT NULL,
      email TEXT NOT NULL,
      leave_type TEXT NOT NULL DEFAULT 'Casual Leave',
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      total_days INTEGER NOT NULL DEFAULT 1,
      reason TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending', 'Approved', 'Rejected')),
      admin_note TEXT DEFAULT '',
      reviewed_by_name TEXT DEFAULT '',
      reviewed_at TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS mock_interviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conducted_by_user_id INTEGER NOT NULL,
      conducted_by_role TEXT NOT NULL DEFAULT 'candidate',
      candidate_user_id INTEGER,
      candidate_name TEXT NOT NULL,
      candidate_email TEXT DEFAULT '',
      application_id INTEGER,
      job_role TEXT NOT NULL,
      company_name TEXT DEFAULT '',
      experience_years REAL DEFAULT 0,
      jd_text TEXT DEFAULT '',
      questions_json TEXT DEFAULT '[]',
      answers_json TEXT DEFAULT '[]',
      overall_score INTEGER NOT NULL DEFAULT 0,
      technical_score INTEGER NOT NULL DEFAULT 0,
      communication_score INTEGER NOT NULL DEFAULT 0,
      clarity_score INTEGER NOT NULL DEFAULT 0,
      verdict TEXT DEFAULT 'Needs Practice',
      summary_feedback TEXT DEFAULT '',
      duration_seconds INTEGER DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Completed',
      assigned_by_user_id INTEGER,
      assigned_by_name TEXT DEFAULT '',
      round_type TEXT DEFAULT 'Technical Screening',
      voice_persona TEXT DEFAULT 'Aoede',
      due_date TEXT DEFAULT '',
      ai_engine TEXT DEFAULT 'built-in',
      transcript_json TEXT DEFAULT '[]',
      strengths_json TEXT DEFAULT '[]',
      red_flags_json TEXT DEFAULT '[]',
      completed_at TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (conducted_by_user_id) REFERENCES users(id) ON DELETE CASCADE
    );
  `);

  // Safe migrations — fetch table infos + schemas in ONE single batch round-trip!
  const [appInfoRes, userInfoRes, mockInfoRes, metaRes] = await db.batch([
    { sql: 'PRAGMA table_info(applications)' },
    { sql: 'PRAGMA table_info(users)' },
    { sql: 'PRAGMA table_info(mock_interviews)' },
    { sql: "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'applications')" },
  ]);
  const appCols = appInfoRes.rows.map((c) => c.name);
  const alterStmts = [];
  if (!appCols.includes('added_by_recruiter')) alterStmts.push({ sql: 'ALTER TABLE applications ADD COLUMN added_by_recruiter INTEGER NOT NULL DEFAULT 0' });
  if (!appCols.includes('added_by_user_id')) alterStmts.push({ sql: 'ALTER TABLE applications ADD COLUMN added_by_user_id INTEGER' });
  if (!appCols.includes('custom_jd')) alterStmts.push({ sql: "ALTER TABLE applications ADD COLUMN custom_jd TEXT DEFAULT ''" });
  if (!appCols.includes('custom_role')) alterStmts.push({ sql: "ALTER TABLE applications ADD COLUMN custom_role TEXT DEFAULT ''" });
  if (!appCols.includes('resume_data_base64')) alterStmts.push({ sql: "ALTER TABLE applications ADD COLUMN resume_data_base64 TEXT DEFAULT ''" });
  if (!appCols.includes('resume_drive_url')) alterStmts.push({ sql: "ALTER TABLE applications ADD COLUMN resume_drive_url TEXT DEFAULT ''" });

  const userCols = userInfoRes.rows.map((c) => c.name);
  if (!userCols.includes('approval_status')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'Approved'" });
  if (!userCols.includes('hrms_access')) alterStmts.push({ sql: 'ALTER TABLE users ADD COLUMN hrms_access INTEGER NOT NULL DEFAULT 1' });
  if (!userCols.includes('address')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN address TEXT DEFAULT ''" });
  if (!userCols.includes('city')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN city TEXT DEFAULT ''" });
  if (!userCols.includes('state')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN state TEXT DEFAULT ''" });
  if (!userCols.includes('pincode')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN pincode TEXT DEFAULT ''" });
  if (!userCols.includes('education')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN education TEXT DEFAULT ''" });
  if (!userCols.includes('professional_experience')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN professional_experience TEXT DEFAULT ''" });
  if (!userCols.includes('job_titles')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN job_titles TEXT DEFAULT ''" });
  if (!userCols.includes('visa_status')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN visa_status TEXT DEFAULT ''" });
  if (!userCols.includes('ssn_encrypted')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN ssn_encrypted TEXT DEFAULT ''" });
  if (!userCols.includes('ssn_last4')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN ssn_last4 TEXT DEFAULT ''" });
  if (!userCols.includes('assigned_recruiter_id')) alterStmts.push({ sql: 'ALTER TABLE users ADD COLUMN assigned_recruiter_id INTEGER' });
  if (!userCols.includes('assigned_at')) alterStmts.push({ sql: "ALTER TABLE users ADD COLUMN assigned_at TEXT DEFAULT ''" });

  const mockCols = (mockInfoRes?.rows || []).map((c) => c.name);
  if (!mockCols.includes('status')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN status TEXT NOT NULL DEFAULT 'Completed'" });
  if (!mockCols.includes('assigned_by_user_id')) alterStmts.push({ sql: 'ALTER TABLE mock_interviews ADD COLUMN assigned_by_user_id INTEGER' });
  if (!mockCols.includes('assigned_by_name')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN assigned_by_name TEXT DEFAULT ''" });
  if (!mockCols.includes('round_type')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN round_type TEXT DEFAULT 'Technical Screening'" });
  if (!mockCols.includes('voice_persona')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN voice_persona TEXT DEFAULT 'Aoede'" });
  if (!mockCols.includes('due_date')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN due_date TEXT DEFAULT ''" });
  if (!mockCols.includes('ai_engine')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN ai_engine TEXT DEFAULT 'built-in'" });
  if (!mockCols.includes('transcript_json')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN transcript_json TEXT DEFAULT '[]'" });
  if (!mockCols.includes('strengths_json')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN strengths_json TEXT DEFAULT '[]'" });
  if (!mockCols.includes('red_flags_json')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN red_flags_json TEXT DEFAULT '[]'" });
  if (!mockCols.includes('completed_at')) alterStmts.push({ sql: "ALTER TABLE mock_interviews ADD COLUMN completed_at TEXT DEFAULT ''" });
  if (alterStmts.length) await db.batch(alterStmts);

  const metaMap = Object.fromEntries(metaRes.rows.map((r) => [r.name, r.sql || '']));
  // Safe migration: upgrade users.role CHECK constraint to include 'co_admin' (atomic single-pipeline batch for Turso)
  const usersSql = metaMap.users || '';
  if (usersSql && !usersSql.includes("'co_admin'")) {
    const tmpCols = 'id, full_name, email, password_hash, role, approval_status, title, phone, location, experience_years, skills, linkedin_url, two_fa_enabled, two_fa_secret, two_fa_pending_secret, two_fa_backup_codes, created_at';
    const migrationStmts = [
      'PRAGMA foreign_keys = OFF',
      `CREATE TABLE IF NOT EXISTS users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('candidate', 'recruiter', 'co_admin', 'admin')),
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
      )`,
      'DELETE FROM users_new',
      `INSERT INTO users_new (${tmpCols}) SELECT ${tmpCols} FROM users`,
      'DROP TABLE users',
      'ALTER TABLE users_new RENAME TO users',
      'PRAGMA foreign_keys = ON',
    ];
    if (USE_TURSO) {
      await tursoPipeline(migrationStmts.map((sql) => ({ sql, args: [] })));
    } else {
      for (const stmt of migrationStmts) localSqlite.exec(stmt);
    }
  }

  // Safe migration: make applications.job_id nullable with ON DELETE SET NULL
  // so deleting job postings never wipes out recruiter-added custom/marketing candidates
  const appsSql = metaMap.applications || '';
  if (appsSql && /job_id\s+INTEGER\s+NOT\s+NULL/i.test(appsSql)) {
    const cols = 'id, job_id, user_id, full_name, email, phone, experience_years, current_company, current_location, notice_period, expected_ctc, work_mode, linkedin_url, cover_note, resume_original_name, resume_stored_name, resume_text, resume_data_base64, ats_score, ats_breakdown_json, status, added_by_recruiter, added_by_user_id, custom_role, custom_jd, applied_at, updated_at';
    const migrationStmts = [
      'PRAGMA foreign_keys = OFF',
      `CREATE TABLE IF NOT EXISTS applications_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id INTEGER,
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
        resume_data_base64 TEXT DEFAULT '',
      resume_drive_url TEXT DEFAULT '',
        ats_score INTEGER NOT NULL DEFAULT 0,
        ats_breakdown_json TEXT DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'Applied' CHECK(status IN ('Applied', 'Shortlisted', 'Interview', 'Offered', 'Rejected')),
        added_by_recruiter INTEGER NOT NULL DEFAULT 0,
        added_by_user_id INTEGER,
        custom_role TEXT DEFAULT '',
        custom_jd TEXT DEFAULT '',
        applied_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE SET NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
      )`,
      'DELETE FROM applications_new',
      `INSERT INTO applications_new (${cols}) SELECT ${cols} FROM applications`,
      'DROP TABLE applications',
      'ALTER TABLE applications_new RENAME TO applications',
      'PRAGMA foreign_keys = ON',
    ];
    if (USE_TURSO) {
      await tursoPipeline(migrationStmts.map((sql) => ({ sql, args: [] })));
    } else {
      for (const stmt of migrationStmts) localSqlite.exec(stmt);
    }
  }
}

async function seedDatabase() {
  // Production mode: NO dummy jobs, NO dummy candidates, NO dummy attendance logs.
  // Only bootstrap the initial Admin account if no admin exists yet.
  const adminCount = (await db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'admin'").get()).count;
  if (adminCount === 0) {
    await db.prepare(`
      INSERT INTO users (full_name, email, password_hash, role, approval_status, title)
      VALUES (?, ?, ?, 'admin', 'Approved', ?)
    `).run(
      'Administrator',
      'admin@ascensoai.com',
      hashPassword('Admin@2026'),
      'System Administrator'
    );
  }
}

async function ensureIndexes() {
  const indexSqls = [
    `CREATE INDEX IF NOT EXISTS idx_apps_sub_cover ON applications(
      added_by_recruiter, applied_at DESC, id DESC,
      added_by_user_id, job_id, user_id, full_name, email, phone,
      experience_years, current_company, current_location, notice_period,
      expected_ctc, work_mode, resume_original_name, resume_stored_name,
      resume_drive_url, ats_score, status, custom_role, updated_at
    )`,
    `CREATE INDEX IF NOT EXISTS idx_apps_cand_lookup ON applications(
      user_id, email, id DESC, resume_original_name, resume_stored_name, resume_drive_url
    )`,
    `CREATE INDEX IF NOT EXISTS idx_apps_rec_sub ON applications(
      added_by_recruiter, added_by_user_id, applied_at DESC, id DESC
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sessions_user_exp ON sessions(user_id, expires_at)`,
    `CREATE INDEX IF NOT EXISTS idx_shifts_user_date ON hrms_shifts(user_id, work_date DESC, id DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_breaks_shift ON hrms_breaks(shift_id, id DESC)`,
  ];
  await db.batch(indexSqls.map((sql) => ({ sql, args: [] })));
}

let initPromise = null;
function initDb() {
  if (!initPromise) {
    initPromise = (async () => {
      await initSchema();
      await ensureIndexes();
      await seedDatabase();
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

module.exports = { db, initDb, DB_PATH, UPLOAD_DIR, USE_TURSO };
