'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { db, initDb, DB_PATH, UPLOAD_DIR, USE_TURSO } = require('./lib/db');
const {
  hashPassword,
  verifyPassword,
  randomToken,
  sha256,
  generateNumericOTP,
  generateBackupCodes,
  generateTOTPSecret,
  generateTOTP,
  verifyTOTP,
  buildOtpAuthURI,
  parseCookies,
  encryptField,
  decryptField,
  extractSSNLast4,
  maskSSN,
  signInterviewToken,
  verifyInterviewToken,
} = require('./lib/auth');
const { analyzeResume } = require('./lib/ats');
const { extractTextFromBuffer, extractTextFromFile } = require('./lib/resumeParser');
const { getNotifyEmail, sendResumeEmail, sendOtpEmail, sendInterviewInviteEmail } = require('./lib/mailer');
const { generateMockQuestions, evaluateMockAnswer, evaluateMockSession } = require('./lib/mockInterview');
const { VOICE_PERSONAS, isGeminiConfigured, createEphemeralLiveToken, evaluateLiveTranscript } = require('./lib/geminiLive');
const { isSimliConfigured, createSimliP2PSession } = require('./lib/simliAvatar');

const INCENTIVE_PER_SUBMISSION_INR = 5500;
const INCENTIVE_MONTHLY_CAP = 25;

// Lightweight column list for ALL application list/lookup queries — NEVER downloads multi-MB resume_data_base64 blobs!
const APP_LIST_COLS_SQL = `
  a.id, a.job_id, a.user_id, a.full_name, a.email, a.phone, a.experience_years,
  a.current_company, a.current_location, a.notice_period, a.expected_ctc, a.work_mode,
  a.linkedin_url, a.cover_note, a.resume_original_name, a.resume_stored_name, a.resume_drive_url,
  CASE WHEN a.resume_data_base64 != '' OR a.resume_stored_name != '' OR a.resume_drive_url != '' THEN 1 ELSE 0 END as has_resume,
  a.ats_score, a.ats_breakdown_json, a.status, a.added_by_recruiter, a.added_by_user_id,
  a.custom_role, a.custom_jd, a.applied_at, a.updated_at
`;

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = 'ascenso_session';
const SESSION_TTL_HOURS = 24 * 7;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml; charset=utf-8',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJSON(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendCSV(res, filename, rows) {
  const csv = rows
    .map((row) =>
      row
        .map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`)
        .join(',')
    )
    .join('\r\n');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(csv);
}

function readJSONBody(req, maxBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large (max 8MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email,
    role: user.role,
    title: user.title,
    phone: user.phone,
    location: user.location,
    address: user.address || '',
    city: user.city || '',
    state: user.state || '',
    pincode: user.pincode || '',
    education: user.education || '',
    professional_experience: user.professional_experience || '',
    job_titles: user.job_titles || '',
    visa_status: user.visa_status || '',
    ssn_last4: user.ssn_last4 || '',
    ssn_masked: maskSSN(user.ssn_last4 || ''),
    experience_years: user.experience_years,
    skills: user.skills,
    linkedin_url: user.linkedin_url,
    approval_status: user.approval_status || 'Approved',
    hrms_access: Boolean(user.hrms_access),
    two_fa_enabled: Boolean(user.two_fa_enabled),
    created_at: user.created_at,
  };
}

async function createSession(userId, userAgent = '', isHttps = false) {
  const rawToken = randomToken(32);
  const tokenHash = sha256(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000).toISOString();
  const ua = String(userAgent).slice(0, 180);
  // Prevent burst duplicate sessions from rapid double-clicks on Login (same user + same browser within 5s)
  await db.batch([
    {
      sql: `UPDATE auth_audit_logs
            SET status = 'Logged Out', logout_at = datetime('now'),
                duration_seconds = MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER))
            WHERE user_id = ? AND status = 'Active' AND user_agent = ? AND login_at >= datetime('now', '-5 seconds')`,
      args: [userId, ua],
    },
    {
      sql: `DELETE FROM sessions
            WHERE user_id = ? AND user_agent = ? AND created_at >= datetime('now', '-5 seconds')`,
      args: [userId, ua],
    },
  ]);
  const sessRes = await db.prepare(`
    INSERT INTO sessions (user_id, token_hash, user_agent, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(userId, tokenHash, ua, expiresAt);
  // Record real login event in auth_audit_logs
  const u = await db.prepare('SELECT email, full_name, role FROM users WHERE id = ?').get(userId);
  if (u) {
    await db.prepare(`
      INSERT INTO auth_audit_logs (user_id, session_id, email, full_name, role, user_agent, status)
      VALUES (?, ?, ?, ?, ?, ?, 'Active')
    `).run(userId, sessRes.lastInsertRowid, u.email, u.full_name, u.role, ua);
  }
  const secureAttr = isHttps ? '; Secure' : '';
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(rawToken)}; Path=/; HttpOnly; SameSite=Lax${secureAttr}; Max-Age=${SESSION_TTL_HOURS * 3600}`;
  return { rawToken, cookie };
}

const heartbeatCache = new Map();

async function getAuthenticatedSession(req) {
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[SESSION_COOKIE];
  if (!rawToken) return null;
  const tokenHash = sha256(rawToken);
  const session = await db.prepare(`
    SELECT s.id as session_id, s.expires_at, u.*
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(tokenHash);
  if (!session) return null;
  if (new Date(session.expires_at).getTime() < Date.now()) {
    await db.batch([
      { sql: "UPDATE auth_audit_logs SET status = 'Logged Out', logout_at = datetime('now'), duration_seconds = MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER)) WHERE session_id = ? AND status = 'Active'", args: [session.session_id] },
      { sql: 'DELETE FROM sessions WHERE id = ?', args: [session.session_id] },
    ]);
    return null;
  }
  // Throttle audit heartbeat to once per 60s per session (avoids redundant remote DB writes)
  const nowMs = Date.now();
  const lastHb = heartbeatCache.get(session.session_id) || 0;
  if (nowMs - lastHb > 60000) {
    heartbeatCache.set(session.session_id, nowMs);
    db.prepare("UPDATE auth_audit_logs SET last_seen_at = datetime('now'), duration_seconds = MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER)) WHERE session_id = ? AND status = 'Active'").run(session.session_id).catch(() => {});
  }
  return session;
}

function clearSessionCookie(isHttps = false) {
  const secureAttr = isHttps ? '; Secure' : '';
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax${secureAttr}; Max-Age=0`;
}

async function closeUserActiveHrmsShift(userId) {
  const activeShifts = await db.prepare("SELECT id FROM hrms_shifts WHERE user_id = ? AND status IN ('Working', 'On Break')").all(userId);
  if (!activeShifts.length) return 0;
  const ist = getCurrentISTString();
  for (const sh of activeShifts) {
    const [, totalRes, grossRes] = await db.batch([
      {
        sql: `UPDATE hrms_breaks
              SET break_end_at = datetime('now'),
                  break_end_ist = ?,
                  duration_seconds = MAX(0, CAST((julianday('now') - julianday(break_start_at)) * 86400 AS INTEGER))
              WHERE shift_id = ? AND (break_end_at = '' OR break_end_at IS NULL)`,
        args: [ist, sh.id],
      },
      { sql: 'SELECT COALESCE(SUM(duration_seconds), 0) as s FROM hrms_breaks WHERE shift_id = ?', args: [sh.id] },
      { sql: "SELECT MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER)) as g FROM hrms_shifts WHERE id = ?", args: [sh.id] },
    ]);
    const totalBreak = Number(totalRes.rows[0]?.s || 0);
    const netWork = Math.max(0, Number(grossRes.rows[0]?.g || 0) - totalBreak);
    await db.batch([
      {
        sql: `UPDATE hrms_shifts
              SET status = 'Logged Out', logout_at = datetime('now'), logout_ist = ?, total_break_seconds = ?, net_work_seconds = ?
              WHERE id = ?`,
        args: [ist, totalBreak, netWork, sh.id],
      },
      { sql: "UPDATE attendance_logs SET check_out_ist = ?, status = 'Completed' WHERE notes = ?", args: [ist, `HRMS Shift #${sh.id}`] },
    ]);
  }
  return activeShifts.length;
}

function getCurrentISTString() {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date()).toUpperCase() + ' IST';
}

function getTodayISTDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function getCurrentISTMonth() {
  return getTodayISTDate().slice(0, 7);
}

// America/New_York (EST/EDT) helpers for recruiter submissions.
// DB timestamps stay in UTC, HRMS attendance stays in IST, so IST & EST never clash.
function parseUtcTimestamp(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s);
  const norm = s.includes('T') ? s : s.replace(' ', 'T');
  const d = new Date(hasTz ? norm : norm + 'Z');
  return isNaN(d) ? null : d;
}

function getEstDateKeyFromUtc(raw) {
  const d = raw ? parseUtcTimestamp(raw) : new Date();
  if (!d) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function getTodayESTDate() {
  return getEstDateKeyFromUtc();
}

function formatEstPartsFromUtc(raw) {
  const d = raw ? parseUtcTimestamp(raw) : new Date();
  if (!d) return { est_date: '', est_time: '', est_tz: 'EST' };
  const est_date = getEstDateKeyFromUtc(d.toISOString());
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).formatToParts(d);
  const est_tz = parts.find((p) => p.type === 'timeZoneName')?.value || 'EST';
  const est_time = parts.filter((p) => p.type !== 'timeZoneName').map((p) => p.value).join('').trim() + ' ' + est_tz;
  return { est_date, est_time, est_tz };
}

function normalizeMonthParam(raw) {
  const s = String(raw || '').trim();
  return /^\d{4}-\d{2}$/.test(s) ? s : getCurrentISTMonth();
}

function expandDatesInMonth(startDate, endDate, month) {
  const out = [];
  const sd = new Date(`${startDate}T00:00:00Z`);
  const ed = new Date(`${endDate}T00:00:00Z`);
  if (isNaN(sd) || isNaN(ed) || ed < sd) return out;
  for (let d = new Date(sd); d <= ed; d.setUTCDate(d.getUTCDate() + 1)) {
    const iso = d.toISOString().slice(0, 10);
    if (iso.startsWith(month + '-')) out.push(iso);
  }
  return out;
}

async function buildRecruiterAttendanceSummary(userId, month) {
  const [shiftsRes, leavesRes, subsRes] = await db.batch([
    {
      sql: `SELECT * FROM hrms_shifts
            WHERE user_id = ? AND work_date LIKE ?
            ORDER BY work_date DESC, id DESC`,
      args: [userId, `${month}-%`],
    },
    {
      sql: `SELECT * FROM hrms_leaves
            WHERE user_id = ? AND status = 'Approved'
              AND (start_date LIKE ? OR end_date LIKE ? OR (start_date < ? AND end_date > ?))
            ORDER BY start_date DESC`,
      args: [userId, `${month}-%`, `${month}-%`, `${month}-01`, `${month}-31`],
    },
    {
      sql: `SELECT strftime('%Y-%m-%d', datetime(applied_at, '+330 minutes')) as ist_date, COUNT(*) as cnt
            FROM applications
            WHERE added_by_recruiter = 1
              AND added_by_user_id = ?
              AND strftime('%Y-%m', datetime(applied_at, '+330 minutes')) = ?
            GROUP BY ist_date`,
      args: [userId, month],
    },
  ]);

  const dailyMap = new Map();
  const ensureDay = (date) => {
    if (!dailyMap.has(date)) {
      dailyMap.set(date, {
        date,
        status: 'No Shift',
        firstLoginIst: '',
        lastLogoutIst: '',
        shiftCount: 0,
        breakSeconds: 0,
        workSeconds: 0,
        submissions: 0,
        leaveType: '',
      });
    }
    return dailyMap.get(date);
  };

  let totalWorkSeconds = 0;
  let totalBreakSeconds = 0;
  const presentDateSet = new Set();

  for (const s of shiftsRes.rows) {
    presentDateSet.add(s.work_date);
    const d = ensureDay(s.work_date);
    d.shiftCount += 1;
    d.breakSeconds += Number(s.total_break_seconds || 0);
    d.workSeconds += Number(s.net_work_seconds || 0);
    totalBreakSeconds += Number(s.total_break_seconds || 0);
    totalWorkSeconds += Number(s.net_work_seconds || 0);
    if (!d.firstLoginIst) d.firstLoginIst = s.login_ist || '';
    else d.firstLoginIst = s.login_ist || d.firstLoginIst;
    if (!d.lastLogoutIst) d.lastLogoutIst = s.logout_ist || (s.status !== 'Logged Out' ? 'Active' : '');
    d.status = s.status === 'On Break' ? 'On Break' : (s.status === 'Working' ? 'Working' : 'Present');
  }

  const leaveDateSet = new Set();
  for (const l of leavesRes.rows) {
    const dates = expandDatesInMonth(l.start_date, l.end_date, month);
    for (const dt of dates) {
      leaveDateSet.add(dt);
      const d = ensureDay(dt);
      d.leaveType = l.leave_type;
      if (!presentDateSet.has(dt)) d.status = `Leave (${l.leave_type})`;
    }
  }

  let totalSubmissions = 0;
  const dailyCounts = {};
  for (const row of subsRes.rows) {
    const c = Number(row.cnt || 0);
    totalSubmissions += c;
    dailyCounts[row.ist_date] = c;
    const d = ensureDay(row.ist_date);
    d.submissions = c;
    if (d.status === 'No Shift' && c > 0) d.status = 'Submitted (No Clock-In)';
  }

  const payable = Math.min(totalSubmissions, INCENTIVE_MONTHLY_CAP);
  const aboveCap = Math.max(0, totalSubmissions - INCENTIVE_MONTHLY_CAP);
  const payoutInr = payable * INCENTIVE_PER_SUBMISSION_INR;

  const dailyRows = [...dailyMap.values()].sort((a, b) => b.date.localeCompare(a.date));

  return {
    month,
    rateInr: INCENTIVE_PER_SUBMISSION_INR,
    cap: INCENTIVE_MONTHLY_CAP,
    maxPayoutInr: INCENTIVE_MONTHLY_CAP * INCENTIVE_PER_SUBMISSION_INR,
    submissions: {
      total: totalSubmissions,
      payable,
      aboveCap,
      payoutInr,
      dailyCounts,
    },
    attendance: {
      presentDays: presentDateSet.size,
      leaveDays: leaveDateSet.size,
      totalWorkSeconds,
      totalBreakSeconds,
      dailyRows,
    },
  };
}

async function buildAdminIncentivesReport(month) {
  const [usersRes, shiftsRes, leavesRes, subsRes] = await db.batch([
    {
      sql: "SELECT id, full_name, email, role, hrms_access, approval_status FROM users WHERE role IN ('recruiter', 'co_admin', 'admin') ORDER BY CASE WHEN role='recruiter' THEN 0 ELSE 1 END, full_name ASC",
      args: [],
    },
    {
      sql: `SELECT user_id, COUNT(DISTINCT work_date) as present_days, COALESCE(SUM(net_work_seconds), 0) as work_sec, COALESCE(SUM(total_break_seconds), 0) as break_sec
            FROM hrms_shifts
            WHERE work_date LIKE ?
            GROUP BY user_id`,
      args: [`${month}-%`],
    },
    {
      sql: `SELECT user_id, start_date, end_date
            FROM hrms_leaves
            WHERE status = 'Approved'
              AND (start_date LIKE ? OR end_date LIKE ? OR (start_date < ? AND end_date > ?))`,
      args: [`${month}-%`, `${month}-%`, `${month}-01`, `${month}-31`],
    },
    {
      sql: `SELECT added_by_user_id as user_id, COUNT(*) as cnt
            FROM applications
            WHERE added_by_recruiter = 1
              AND added_by_user_id IS NOT NULL
              AND strftime('%Y-%m', datetime(applied_at, '+330 minutes')) = ?
            GROUP BY added_by_user_id`,
      args: [month],
    },
  ]);

  const shiftMap = new Map(shiftsRes.rows.map((r) => [Number(r.user_id), r]));
  const subMap = new Map(subsRes.rows.map((r) => [Number(r.user_id), Number(r.cnt || 0)]));
  const leaveMap = new Map();
  for (const l of leavesRes.rows) {
    const uid = Number(l.user_id);
    if (!leaveMap.has(uid)) leaveMap.set(uid, new Set());
    const set = leaveMap.get(uid);
    for (const dt of expandDatesInMonth(l.start_date, l.end_date, month)) set.add(dt);
  }

  const rows = usersRes.rows
    .filter((u) => u.role === 'recruiter' || subMap.has(u.id) || shiftMap.has(u.id))
    .map((u) => {
      const sh = shiftMap.get(u.id);
      const totalSub = subMap.get(u.id) || 0;
      const payable = Math.min(totalSub, INCENTIVE_MONTHLY_CAP);
      const aboveCap = Math.max(0, totalSub - INCENTIVE_MONTHLY_CAP);
      const payoutInr = payable * INCENTIVE_PER_SUBMISSION_INR;
      return {
        id: u.id,
        full_name: u.full_name,
        email: u.email,
        role: u.role,
        hrms_access: Boolean(u.hrms_access),
        present_days: Number(sh?.present_days || 0),
        leave_days: leaveMap.get(u.id)?.size || 0,
        total_work_seconds: Number(sh?.work_sec || 0),
        total_break_seconds: Number(sh?.break_sec || 0),
        total_submissions: totalSub,
        payable_submissions: payable,
        above_cap_submissions: aboveCap,
        rate_inr: INCENTIVE_PER_SUBMISSION_INR,
        payout_inr: payoutInr,
      };
    });

  const totals = rows.reduce(
    (acc, r) => {
      acc.totalSubmissions += r.total_submissions;
      acc.totalPayable += r.payable_submissions;
      acc.totalAboveCap += r.above_cap_submissions;
      acc.totalPayoutInr += r.payout_inr;
      acc.totalPresentDays += r.present_days;
      if (r.total_submissions > 0 || r.present_days > 0) acc.activeRecruiters += 1;
      return acc;
    },
    { totalSubmissions: 0, totalPayable: 0, totalAboveCap: 0, totalPayoutInr: 0, totalPresentDays: 0, activeRecruiters: 0 }
  );

  return {
    month,
    rateInr: INCENTIVE_PER_SUBMISSION_INR,
    cap: INCENTIVE_MONTHLY_CAP,
    maxPayoutInr: INCENTIVE_MONTHLY_CAP * INCENTIVE_PER_SUBMISSION_INR,
    rows,
    totals,
  };
}

function saveUploadedResume(originalName, base64Data) {
  if (!originalName || !base64Data) return { originalName: '', storedName: '' };
  const ext = path.extname(originalName).toLowerCase();
  const allowed = new Set(['.pdf', '.doc', '.docx', '.txt', '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);
  if (!allowed.has(ext)) {
    throw new Error('Only PDF, DOC, DOCX, TXT, or scanned image resumes (PNG, JPG, WEBP, BMP, TIFF) are allowed.');
  }
  const cleanBase = path.basename(originalName, ext).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  const storedName = `${Date.now()}_${randomToken(4)}_${cleanBase}${ext}`;
  const rawBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
  const buffer = Buffer.from(rawBase64, 'base64');
  if (buffer.length > 8 * 1024 * 1024) {
    throw new Error('Resume file must be 8MB or smaller.');
  }
  fs.writeFileSync(path.join(UPLOAD_DIR, storedName), buffer);
  return { originalName: path.basename(originalName), storedName };
}

const SEO_PUBLIC_PAGES = [
  { route: '/', file: '/index.html', changefreq: 'daily', priority: '1.0' },
  { route: '/careers.html', file: '/careers.html', changefreq: 'daily', priority: '0.9' },
  { route: '/candidate-login.html', file: '/candidate-login.html', changefreq: 'weekly', priority: '0.8' },
  { route: '/recruiter-login.html', file: '/recruiter-login.html', changefreq: 'weekly', priority: '0.8' },
  { route: '/admin-login.html', file: '/admin-login.html', changefreq: 'weekly', priority: '0.6' },
];
const SEO_FILE_TO_ROUTE = new Map(SEO_PUBLIC_PAGES.map((p) => [p.file, p.route]));
const PRIVATE_DASHBOARD_FILES = new Set([
  '/admin-dashboard.html',
  '/recruiter-dashboard.html',
  '/candidate-dashboard.html',
]);

function escapeSeoAttr(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

const DEFAULT_SITE_URL = 'https://ascenso-ai-hrms.vercel.app';

function getBaseUrl(req) {
  const configured = String(process.env.SITE_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(configured)) {
    return configured;
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  const proto = (forwardedProto === 'https' || forwardedProto === 'http')
    ? forwardedProto
    : (process.env.VERCEL ? 'https' : 'http');
  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
  const safeHost = /^[a-z0-9.-]+(:\d+)?$/i.test(rawHost) ? rawHost : `localhost:${PORT}`;
  // Point all *.vercel.app preview/deployment hosts to the canonical production subdomain
  if (/\.vercel\.app$/i.test(safeHost)) {
    return DEFAULT_SITE_URL;
  }
  return `${proto}://${safeHost}`;
}

function serveRobotsTxt(req, res) {
  const baseUrl = getBaseUrl(req);
  const body = [
    'User-agent: *',
    'Allow: /',
    'Allow: /careers.html',
    'Allow: /candidate-login.html',
    'Allow: /recruiter-login.html',
    'Allow: /admin-login.html',
    'Disallow: /admin-dashboard.html',
    'Disallow: /recruiter-dashboard.html',
    'Disallow: /candidate-dashboard.html',
    'Disallow: /api/',
    '',
    `Sitemap: ${baseUrl}/sitemap.xml`,
    '',
  ].join('\n');
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'public, max-age=3600',
  });
  return res.end(body);
}

function serveSitemapXml(req, res) {
  const baseUrl = getBaseUrl(req);
  const today = new Date().toISOString().slice(0, 10);
  const urls = SEO_PUBLIC_PAGES.map((p) => {
    const loc = escapeSeoAttr(`${baseUrl}${p.route}`);
    return [
      '  <url>',
      `    <loc>${loc}</loc>`,
      `    <lastmod>${today}</lastmod>`,
      `    <changefreq>${p.changefreq}</changefreq>`,
      `    <priority>${p.priority}</priority>`,
      '  </url>',
    ].join('\n');
  }).join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  res.writeHead(200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'public, max-age=3600',
  });
  return res.end(xml);
}

function serveStaticFile(req, res, pathname) {
  if (pathname === '/robots.txt') return serveRobotsTxt(req, res);
  if (pathname === '/sitemap.xml') return serveSitemapXml(req, res);

  let target = pathname === '/' ? '/index.html' : pathname;
  // Clean URL shortcuts
  if (!path.extname(target)) {
    const htmlCandidate = path.join(PUBLIC_DIR, `${target.replace(/^\/+/, '')}.html`);
    if (fs.existsSync(htmlCandidate)) {
      target = `/${target.replace(/^\/+/, '')}.html`;
    }
  }
  const resolved = path.resolve(PUBLIC_DIR, `.${target}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not Found');
  }
  const ext = path.extname(resolved).toLowerCase();
  const headers = {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
  };
  if (ext === '.html' || ext === '.js' || ext === '.css') {
    headers['Cache-Control'] = 'no-cache, must-revalidate';
  }
  if (PRIVATE_DASHBOARD_FILES.has(target)) {
    headers['X-Robots-Tag'] = 'noindex, nofollow';
  }

  // Inject dynamic absolute canonical, og:url, and optional Google Search Console verification tag
  if (ext === '.html' && SEO_FILE_TO_ROUTE.has(target)) {
    const baseUrl = getBaseUrl(req);
    const canonicalUrl = escapeSeoAttr(`${baseUrl}${SEO_FILE_TO_ROUTE.get(target)}`);
    const verificationCode = String(process.env.GOOGLE_SITE_VERIFICATION || '').trim();
    const extraTags = [
      `  <link rel="canonical" href="${canonicalUrl}" />`,
      `  <meta property="og:url" content="${canonicalUrl}" />`,
    ];
    if (verificationCode) {
      extraTags.push(`  <meta name="google-site-verification" content="${escapeSeoAttr(verificationCode)}" />`);
    }
    let html = fs.readFileSync(resolved, 'utf8');
    // Remove static canonical/og:url tags first so dynamic values never duplicate
    html = html
      .replace(/\s*<link\s+rel=["']canonical["'][^>]*>\s*/gi, '\n')
      .replace(/\s*<meta\s+property=["']og:url["'][^>]*>\s*/gi, '\n');
    html = html.replace('</head>', `${extraTags.join('\n')}\n</head>`);
    res.writeHead(200, headers);
    return res.end(html);
  }

  res.writeHead(200, headers);
  fs.createReadStream(resolved).pipe(res);
}

// Strict per-recruiter visibility:
// - If the candidate is assigned to a recruiter -> ONLY that assigned recruiter sees their applications.
// - If the candidate is unassigned -> ONLY the recruiter who added the application sees it.
// - Admin / Co-Admin see everything.
const RECRUITER_APP_SCOPE_SQL = `(
  EXISTS (
    SELECT 1 FROM users u
    WHERE (u.id = a.user_id OR lower(u.email) = lower(a.email))
      AND u.assigned_recruiter_id = ?
  )
  OR (
    a.added_by_user_id = ?
    AND NOT EXISTS (
      SELECT 1 FROM users u
      WHERE (u.id = a.user_id OR lower(u.email) = lower(a.email))
        AND u.assigned_recruiter_id IS NOT NULL
        AND u.assigned_recruiter_id != ?
    )
  )
)`;

async function canRecruiterAccessApp(session, appId) {
  if (session.role === 'admin' || session.role === 'co_admin') return true;
  if (session.role !== 'recruiter') return false;
  const row = await db.prepare(`
    SELECT a.id FROM applications a
    WHERE a.id = ? AND ${RECRUITER_APP_SCOPE_SQL}
  `).get(appId, session.id, session.id, session.id);
  return Boolean(row);
}

async function handleAPI(req, res, url) {
  await initDb();
  const { pathname, searchParams } = url;
  const method = req.method;
  const isHttps = req.headers['x-forwarded-proto'] === 'https';

  // ---------- PUBLIC STATS & JOBS ----------
  if (method === 'GET' && pathname === '/api/stats') {
    const openRoles = (await db.prepare("SELECT COUNT(*) as c FROM jobs WHERE status = 'Open'").get()).c;
    const totalApps = (await db.prepare('SELECT COUNT(*) as c FROM applications').get()).c;
    const shortlisted = (await db.prepare("SELECT COUNT(*) as c FROM applications WHERE status = 'Shortlisted'").get()).c;
    const interviews = (await db.prepare("SELECT COUNT(*) as c FROM applications WHERE status = 'Interview'").get()).c;
    return sendJSON(res, 200, {
      openRoles,
      activeApplicants: totalApps,
      shortlisted,
      interviews,
      istTime: getCurrentISTString(),
      dbEngine: db.engineName,
    });
  }

  if (method === 'GET' && pathname === '/api/jobs') {
    const q = (searchParams.get('q') || '').trim().toLowerCase();
    const dept = (searchParams.get('department') || '').trim();
    const loc = (searchParams.get('location') || '').trim();
    const includeClosed = searchParams.get('includeClosed') === '1';

    let rows = includeClosed
      ? await db.prepare('SELECT * FROM jobs ORDER BY id ASC').all()
      : await db.prepare("SELECT * FROM jobs WHERE status = 'Open' ORDER BY id ASC").all();

    if (q) {
      rows = rows.filter(
        (j) =>
          j.title.toLowerCase().includes(q) ||
          j.department.toLowerCase().includes(q) ||
          j.description.toLowerCase().includes(q) ||
          j.job_code.toLowerCase().includes(q)
      );
    }
    if (dept && dept !== 'All') rows = rows.filter((j) => j.department === dept);
    if (loc && loc !== 'All') rows = rows.filter((j) => j.location === loc);

    const allOpen = await db.prepare("SELECT department, location FROM jobs WHERE status = 'Open'").all();
    const departments = [...new Set(allOpen.map((r) => r.department))].sort();
    const locations = [...new Set(allOpen.map((r) => r.location))].sort();
    return sendJSON(res, 200, { jobs: rows, departments, locations });
  }

  // ---------- ATS ANALYZER (SUPPORTS REAL TXT / DOCX / PDF FILES) ----------
  if (method === 'POST' && pathname === '/api/ats/analyze') {
    const body = await readJSONBody(req);
    const { jobDescription = '', yearsExp = 0, fileName = '', fileBase64 = '' } = body;
    let resumeText = String(body.resumeText || '').trim();
    let parseMethod = resumeText ? 'pasted-text' : 'none';

    if (fileName && fileBase64) {
      const rawBase64 = fileBase64.includes(',') ? fileBase64.split(',')[1] : fileBase64;
      const buf = Buffer.from(rawBase64, 'base64');
      const parsed = extractTextFromBuffer(buf, fileName);
      if (parsed.text) {
        resumeText = parsed.text;
        parseMethod = parsed.method;
      } else {
        parseMethod = parsed.method;
      }
    }

    if (!jobDescription.trim()) {
      return sendJSON(res, 400, { error: 'Job description is required.' });
    }
    if (!resumeText) {
      return sendJSON(res, 400, {
        error: parseMethod === 'pdf-scanned-or-unsupported'
          ? 'This PDF appears to be scanned/image-based or uses custom encoding. Paste your resume text directly or upload a .docx/.txt file.'
          : 'Please paste your resume text or upload a readable .txt, .docx, or text-based .pdf file.',
      });
    }

    const result = analyzeResume(resumeText, jobDescription, yearsExp);
    return sendJSON(res, 200, {
      ...result,
      parseMethod,
      extractedChars: resumeText.length,
      extractedPreview: resumeText.slice(0, 600),
    });
  }

  // ---------- AUTH: REGISTER (CANDIDATE) ----------
  if (method === 'POST' && pathname === '/api/auth/register') {
    const body = await readJSONBody(req);
    const fullName = String(body.fullName || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const phone = String(body.phone || '').trim();

    if (!fullName || !email || !email.includes('@')) {
      return sendJSON(res, 400, { error: 'Valid full name and email are required.' });
    }
    if (password.length < 8) {
      return sendJSON(res, 400, { error: 'Password must be at least 8 characters long.' });
    }
    const existing = await db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return sendJSON(res, 409, { error: 'An account with this email already exists.' });
    }

    const result = await db.prepare(`
      INSERT INTO users (full_name, email, password_hash, role, phone, title)
      VALUES (?, ?, ?, 'candidate', ?, 'Candidate')
    `).run(fullName, email, hashPassword(password), phone);

    // Link any previous guest applications submitted with this email
    await db.prepare('UPDATE applications SET user_id = ? WHERE lower(email) = ? AND user_id IS NULL').run(
      result.lastInsertRowid,
      email
    );

    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(result.lastInsertRowid);
    const { cookie } = await createSession(user.id, req.headers['user-agent'], isHttps);
    return sendJSON(res, 201, { user: sanitizeUser(user) }, { 'Set-Cookie': cookie });
  }

  // ---------- AUTH: REQUEST RECRUITER ACCESS (ADMIN APPROVAL REQUIRED) ----------
  if (method === 'POST' && pathname === '/api/auth/register-recruiter') {
    const body = await readJSONBody(req);
    const fullName = String(body.fullName || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const phone = String(body.phone || '').trim();
    const title = String(body.title || 'Recruiter').trim();
    const password = String(body.password || '');

    if (!fullName || !email || !email.includes('@')) {
      return sendJSON(res, 400, { error: 'Valid full name and work email are required.' });
    }
    if (password.length < 8) {
      return sendJSON(res, 400, { error: 'Password must be at least 8 characters long.' });
    }
    if (await db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      return sendJSON(res, 409, { error: 'An account or pending request with this email already exists.' });
    }

    const r = await db.prepare(`
      INSERT INTO users (full_name, email, password_hash, role, approval_status, hrms_access, phone, title)
      VALUES (?, ?, ?, 'recruiter', 'Pending', 1, ?, ?)
    `).run(fullName, email, hashPassword(password), phone, title);

    await db.prepare(`
      INSERT INTO notifications (recipient_role, type, title, message, related_user_id)
      VALUES ('admin', 'recruiter_request', ?, ?, ?)
    `).run(
      'New Recruiter Approval Request',
      `${fullName} (${email}) requested Recruiter access as "${title}".`,
      r.lastInsertRowid
    );

    console.log(`[ADMIN NOTIFICATION] New recruiter request: ${fullName} <${email}> — pending Admin approval.`);
    return sendJSON(res, 201, {
      message: 'Your recruiter access request has been submitted and the Admin has been notified. You can sign in once approved.',
      approvalStatus: 'Pending',
    });
  }

  // ---------- AUTH: LOGIN (WITH 2FA SUPPORT) ----------
  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJSONBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const expectedRole = body.role ? String(body.role) : null;

    const user = await db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return sendJSON(res, 401, { error: 'Invalid email or password.' });
    }
    if (expectedRole) {
      const allowed = user.role === expectedRole || user.role === 'admin' || user.role === 'co_admin';
      if (!allowed) {
        return sendJSON(res, 403, { error: `This account is registered as a ${user.role}. Please use the ${user.role === 'co_admin' ? 'admin' : user.role} login portal.` });
      }
    }
    if (user.role === 'recruiter' && user.approval_status === 'Pending') {
      return sendJSON(res, 403, { error: 'Your recruiter account is pending Admin approval. The Admin has been notified.' });
    }
    if (user.role === 'recruiter' && user.approval_status === 'Rejected') {
      return sendJSON(res, 403, { error: 'Your recruiter access request was rejected by the Admin.' });
    }
    if (user.role === 'candidate' && user.approval_status === 'Pending') {
      return sendJSON(res, 403, { error: 'Your candidate profile is pending Admin approval. The Admin has been notified.' });
    }
    if (user.role === 'candidate' && user.approval_status === 'Rejected') {
      return sendJSON(res, 403, { error: 'Your candidate profile was rejected by the Admin.' });
    }

    if (user.two_fa_enabled) {
      const challengeToken = randomToken(24);
      const emailOtp = generateNumericOTP(6);
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      await db.prepare(`
        INSERT INTO two_fa_challenges (user_id, challenge_token_hash, email_otp_hash, expires_at)
        VALUES (?, ?, ?, ?)
      `).run(user.id, sha256(challengeToken), sha256(emailOtp), expiresAt);

      const otpMail = await sendOtpEmail(
        user.email,
        'Your ASCENSO AI 2FA Login Code',
        'Two-Step Verification Code',
        emailOtp,
        'Enter this 6-digit code to finish signing in. It expires in 10 minutes.'
      );
      console.log(`[2FA OTP] ${user.email} -> Email OTP generated (sent=${otpMail.sent})`);
      return sendJSON(res, 200, {
        requires2FA: true,
        challengeToken,
        email: user.email,
        // Exposed only when email delivery isn't configured/active so local testing works seamlessly
        devEmailOtp: otpMail.sent ? undefined : emailOtp,
      });
    }

    const { cookie } = await createSession(user.id, req.headers['user-agent'], isHttps);
    return sendJSON(res, 200, { user: sanitizeUser(user) }, { 'Set-Cookie': cookie });
  }

  // ---------- AUTH: VERIFY 2FA (TOTP / EMAIL OTP / BACKUP CODE) ----------
  if (method === 'POST' && pathname === '/api/auth/verify-2fa') {
    const body = await readJSONBody(req);
    const challengeToken = String(body.challengeToken || '');
    const code = String(body.code || '').trim().toUpperCase();

    if (!challengeToken || !code) {
      return sendJSON(res, 400, { error: 'Challenge token and verification code are required.' });
    }

    const challenge = await db.prepare(`
      SELECT c.*, u.*
      FROM two_fa_challenges c
      JOIN users u ON u.id = c.user_id
      WHERE c.challenge_token_hash = ?
    `).get(sha256(challengeToken));

    if (!challenge) {
      return sendJSON(res, 401, { error: 'Invalid or expired 2FA session. Please sign in again.' });
    }
    if (new Date(challenge.expires_at).getTime() < Date.now() || challenge.attempts >= 5) {
      await db.prepare('DELETE FROM two_fa_challenges WHERE challenge_token_hash = ?').run(sha256(challengeToken));
      return sendJSON(res, 401, { error: '2FA challenge expired or too many attempts. Please sign in again.' });
    }

    const cleanDigits = code.replace(/\s+/g, '');
    const matchesTOTP = challenge.two_fa_secret && verifyTOTP(challenge.two_fa_secret, cleanDigits);
    const matchesEmailOtp = sha256(cleanDigits) === challenge.email_otp_hash;

    let matchesBackup = false;
    let remainingBackups = [];
    try {
      const storedHashes = JSON.parse(challenge.two_fa_backup_codes || '[]');
      const codeHash = sha256(code);
      if (storedHashes.includes(codeHash)) {
        matchesBackup = true;
        remainingBackups = storedHashes.filter((h) => h !== codeHash);
      }
    } catch {
      remainingBackups = [];
    }

    if (!matchesTOTP && !matchesEmailOtp && !matchesBackup) {
      await db.prepare('UPDATE two_fa_challenges SET attempts = attempts + 1 WHERE challenge_token_hash = ?').run(sha256(challengeToken));
      return sendJSON(res, 401, { error: 'Invalid 2FA verification code.' });
    }

    if (matchesBackup) {
      await db.prepare('UPDATE users SET two_fa_backup_codes = ? WHERE id = ?').run(
        JSON.stringify(remainingBackups),
        challenge.user_id
      );
    }

    await db.prepare('DELETE FROM two_fa_challenges WHERE challenge_token_hash = ?').run(sha256(challengeToken));
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(challenge.user_id);
    const { cookie } = await createSession(user.id, req.headers['user-agent'], isHttps);
    return sendJSON(res, 200, { user: sanitizeUser(user), usedBackupCode: matchesBackup }, { 'Set-Cookie': cookie });
  }

  // ---------- AUTH: LOGOUT ----------
  if (method === 'POST' && pathname === '/api/auth/logout') {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE]) {
      const tokHash = sha256(cookies[SESSION_COOKIE]);
      const sess = await db.prepare('SELECT id, user_id FROM sessions WHERE token_hash = ?').get(tokHash);
      if (sess) {
        const userSessRows = await db.prepare('SELECT id FROM sessions WHERE user_id = ?').all(sess.user_id);
        for (const row of userSessRows) heartbeatCache.delete(row.id);
        await db.batch([
          {
            sql: `UPDATE auth_audit_logs
                  SET status = 'Logged Out',
                      logout_at = datetime('now'),
                      last_seen_at = datetime('now'),
                      duration_seconds = MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER))
                  WHERE user_id = ? AND status = 'Active'`,
            args: [sess.user_id],
          },
          { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [sess.user_id] },
        ]);
        // Automatically close any active HRMS shift & open break when user signs out
        await closeUserActiveHrmsShift(sess.user_id);
      }
    }
    return sendJSON(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie(isHttps) });
  }

  // ---------- AUTH: SESSION STATUS (NO 401 NOISE FOR PUBLIC PAGES) ----------
  if (method === 'GET' && pathname === '/api/auth/session') {
    const session = await getAuthenticatedSession(req);
    return sendJSON(res, 200, {
      authenticated: Boolean(session),
      user: session ? sanitizeUser(session) : null,
    });
  }

  // ---------- AUTH: ME ----------
  if (method === 'GET' && pathname === '/api/auth/me') {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const sessions = await db.prepare('SELECT id, user_agent, created_at, expires_at FROM sessions WHERE user_id = ? ORDER BY id DESC').all(session.id);
    const backupCount = JSON.parse(session.two_fa_backup_codes || '[]').length;
    return sendJSON(res, 200, {
      user: sanitizeUser(session),
      currentSessionId: session.session_id,
      activeSessions: sessions,
      backupCodesRemaining: backupCount,
    });
  }

  // ---------- AUTH: FORGOT PASSWORD ----------
  if (method === 'POST' && pathname === '/api/auth/forgot-password') {
    const body = await readJSONBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) {
      return sendJSON(res, 400, { error: 'Please enter a valid email address.' });
    }
    const user = await db.prepare('SELECT id, email FROM users WHERE email = ?').get(email);
    let devResetCode;
    if (user) {
      const otp = generateNumericOTP(6);
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      await db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
      await db.prepare('INSERT INTO password_resets (user_id, otp_hash, expires_at) VALUES (?, ?, ?)').run(
        user.id,
        sha256(otp),
        expiresAt
      );
      const mailRes = await sendOtpEmail(
        user.email,
        'Reset Your ASCENSO AI Password',
        'Password Reset Code',
        otp,
        'Use this 6-digit code to reset your password. It expires in 15 minutes.'
      );
      console.log(`[PASSWORD RESET OTP] ${user.email} -> generated (sent=${mailRes.sent})`);
      if (!mailRes.sent) devResetCode = otp;
    }
    return sendJSON(res, 200, {
      message: 'If that email exists in our database, a 6-digit password reset code has been generated.',
      devResetCode,
    });
  }

  // ---------- AUTH: RESET PASSWORD ----------
  if (method === 'POST' && pathname === '/api/auth/reset-password') {
    const body = await readJSONBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    const code = String(body.code || '').replace(/\s+/g, '');
    const newPassword = String(body.newPassword || '');

    if (!email || !/^\d{6}$/.test(code)) {
      return sendJSON(res, 400, { error: 'Email and 6-digit reset code are required.' });
    }
    if (newPassword.length < 8) {
      return sendJSON(res, 400, { error: 'New password must be at least 8 characters.' });
    }

    const user = await db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (!user) return sendJSON(res, 400, { error: 'Invalid reset code or email.' });

    const reset = await db.prepare(`
      SELECT * FROM password_resets
      WHERE user_id = ? AND used = 0
      ORDER BY id DESC LIMIT 1
    `).get(user.id);

    if (!reset || reset.otp_hash !== sha256(code) || new Date(reset.expires_at).getTime() < Date.now()) {
      return sendJSON(res, 400, { error: 'Reset code is invalid or expired.' });
    }

    await db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), user.id);
    await db.prepare('UPDATE password_resets SET used = 1 WHERE id = ?').run(reset.id);
    // Invalidate all existing sessions after password reset
    await db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    return sendJSON(res, 200, { message: 'Password updated successfully. Please sign in with your new password.' });
  }

  // ---------- AUTH: CHANGE PASSWORD (AUTHENTICATED) ----------
  if (method === 'POST' && pathname === '/api/auth/change-password') {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const body = await readJSONBody(req);
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');
    if (!verifyPassword(currentPassword, session.password_hash)) {
      return sendJSON(res, 400, { error: 'Current password is incorrect.' });
    }
    if (newPassword.length < 8) {
      return sendJSON(res, 400, { error: 'New password must be at least 8 characters.' });
    }
    await db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), session.id);
    await db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(session.id, session.session_id);
    return sendJSON(res, 200, { message: 'Password changed and other sessions signed out.' });
  }

  // ---------- AUTH: 2FA SETUP / ENABLE / DISABLE ----------
  if (method === 'POST' && pathname === '/api/auth/2fa/setup') {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const secret = generateTOTPSecret();
    await db.prepare('UPDATE users SET two_fa_pending_secret = ? WHERE id = ?').run(secret, session.id);
    const otpauthUri = buildOtpAuthURI(secret, session.email);
    return sendJSON(res, 200, {
      secret,
      otpauthUri,
      currentCodeHint: process.env.NODE_ENV === 'production' ? undefined : generateTOTP(secret),
    });
  }

  if (method === 'POST' && pathname === '/api/auth/2fa/enable') {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const body = await readJSONBody(req);
    const code = String(body.code || '').replace(/\s+/g, '');
    const pendingSecret = session.two_fa_pending_secret;
    if (!pendingSecret) {
      return sendJSON(res, 400, { error: 'Start 2FA setup first.' });
    }
    if (!verifyTOTP(pendingSecret, code)) {
      return sendJSON(res, 400, { error: 'Invalid 6-digit authenticator code. Try the current code.' });
    }
    const backupCodes = generateBackupCodes(6);
    const hashedBackups = backupCodes.map((c) => sha256(c));
    await db.prepare(`
      UPDATE users
      SET two_fa_enabled = 1, two_fa_secret = ?, two_fa_pending_secret = '', two_fa_backup_codes = ?
      WHERE id = ?
    `).run(pendingSecret, JSON.stringify(hashedBackups), session.id);
    return sendJSON(res, 200, { message: 'Two-step authentication enabled!', backupCodes });
  }

  if (method === 'POST' && pathname === '/api/auth/2fa/disable') {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const body = await readJSONBody(req);
    if (!verifyPassword(String(body.password || ''), session.password_hash)) {
      return sendJSON(res, 400, { error: 'Incorrect password.' });
    }
    await db.prepare(`
      UPDATE users
      SET two_fa_enabled = 0, two_fa_secret = '', two_fa_pending_secret = '', two_fa_backup_codes = '[]'
      WHERE id = ?
    `).run(session.id);
    return sendJSON(res, 200, { message: 'Two-step authentication disabled.' });
  }

  // ---------- SESSION REVOCATION ----------
  if (method === 'DELETE' && pathname.startsWith('/api/auth/sessions/')) {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const id = Number(pathname.split('/').pop());
    await db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(id, session.id);
    return sendJSON(res, 200, { ok: true });
  }

  // ---------- SUBMIT APPLICATION (PUBLIC OR LOGGED-IN) ----------
  if (method === 'POST' && pathname === '/api/applications') {
    const session = await getAuthenticatedSession(req);
    const body = await readJSONBody(req);
    const jobId = Number(body.jobId);
    const job = await db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
    if (!job) return sendJSON(res, 404, { error: 'Selected job posting not found.' });

    const fullName = String(body.fullName || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const phone = String(body.phone || '').trim();
    const experienceYears = Number(body.experienceYears) || 0;
    const currentCompany = String(body.currentCompany || '').trim();
    const currentLocation = String(body.currentLocation || '').trim();
    const noticePeriod = String(body.noticePeriod || '30 Days').trim();
    const expectedCtc = String(body.expectedCtc || '').trim();
    const workMode = String(body.workMode || 'Hybrid').trim();
    const linkedinUrl = String(body.linkedinUrl || '').trim();
    const coverNote = String(body.coverNote || '').trim();
    const resumeText = String(body.resumeText || '').trim();

    if (!fullName || !email || !email.includes('@') || !phone) {
      return sendJSON(res, 400, { error: 'Full name, valid email, and phone number are required.' });
    }

    let uploaded = { originalName: '', storedName: '' };
    let resumeDataBase64 = '';
    let extractedResumeText = resumeText;
    let parseMethod = resumeText ? 'manual' : 'none';
    if (body.resumeBase64 && body.resumeFileName) {
      resumeDataBase64 = String(body.resumeBase64).slice(0, 4 * 1024 * 1024);
      uploaded = saveUploadedResume(body.resumeFileName, body.resumeBase64);
      const savedPath = path.join(UPLOAD_DIR, uploaded.storedName);
      const parsed = extractTextFromFile(savedPath, uploaded.originalName);
      if (parsed.text) {
        extractedResumeText = parsed.text;
        parseMethod = parsed.method;
      } else {
        parseMethod = parsed.method;
      }
    }

    const atsInput = extractedResumeText || `${fullName} ${currentCompany} ${coverNote} ${experienceYears} years experience`;
    const atsResult = analyzeResume(atsInput, job.description, experienceYears);

    // Forward resume directly to careers.ascensoai@gmail.com; skip Turso binary blob storage once delivered!
    let emailedResult = { sent: false, to: getNotifyEmail() };
    if (body.resumeBase64 && body.resumeFileName) {
      emailedResult = await sendResumeEmail({
        companyName: currentCompany,
        fullName,
        email,
        phone,
        roleTitle: job.title,
        location: currentLocation || job.location,
        experienceYears,
        atsScore: atsResult.totalScore,
        submittedBy: 'Public Careers Page',
        jd: job.description,
        resumeFileName: uploaded.originalName || body.resumeFileName,
        resumeBase64: body.resumeBase64,
      });
      if (emailedResult.sent) {
        resumeDataBase64 = '';
      }
    }

    const linkedUserId = session
      ? session.id
      : ((await db.prepare('SELECT id FROM users WHERE email = ?').get(email))?.id || null);

    const result = await db.prepare(`
      INSERT INTO applications (
        job_id, user_id, full_name, email, phone, experience_years,
        current_company, current_location, notice_period, expected_ctc, work_mode,
        linkedin_url, cover_note, resume_original_name, resume_stored_name, resume_text, resume_data_base64, resume_drive_url,
        ats_score, ats_breakdown_json, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Applied')
    `).run(
      job.id, linkedUserId, fullName, email, phone, experienceYears,
      currentCompany, currentLocation, noticePeriod, expectedCtc, workMode,
      linkedinUrl, coverNote, uploaded.originalName, uploaded.storedName, extractedResumeText, resumeDataBase64, emailedResult.driveUrl || '',
      atsResult.totalScore,
      JSON.stringify({
        keywords: atsResult.breakdown.keywords.score,
        sections: atsResult.breakdown.sections.score,
        experience: atsResult.breakdown.experience.score,
        readability: atsResult.breakdown.readability.score,
      })
    );

    return sendJSON(res, 201, {
      id: result.lastInsertRowid,
      jobTitle: job.title,
      jobCode: job.job_code,
      atsScore: atsResult.totalScore,
      emailedTo: emailedResult.sent ? emailedResult.to : null,
      storedInDb: Boolean(resumeDataBase64),
      parseMethod,
      ats: atsResult,
    });
  }

  // ---------- PREVIEW RESUME & APPLICATION DETAILS (PROTECTED) ----------
  const previewMatch = pathname.match(/^\/api\/applications\/(\d+)\/preview$/);
  if (method === 'GET' && previewMatch) {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const appId = Number(previewMatch[1]);
    const app = await db.prepare(`
      SELECT a.*, COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as job_title,
             CASE WHEN a.custom_role != '' OR j.id IS NULL THEN 'CUSTOM' ELSE j.job_code END as job_code,
             COALESCE(j.department, 'Client / Marketing') as department,
             COALESCE(j.location, a.current_location, '') as job_location,
             COALESCE(j.experience_label, '') as experience_label,
             COALESCE(j.description, '') as job_description,
             COALESCE(j.responsibilities, '') as job_responsibilities
      FROM applications a
      LEFT JOIN jobs j ON j.id = a.job_id
      WHERE a.id = ?
    `).get(appId);
    if (!app) return sendJSON(res, 404, { error: 'Application not found.' });
    const isElevated = session.role === 'admin' || session.role === 'co_admin';
    const isOwner = app.user_id === session.id || app.email.toLowerCase() === session.email.toLowerCase();
    const isAllowedRec = session.role === 'recruiter' && await canRecruiterAccessApp(session, app.id);
    if (!isElevated && !isOwner && !isAllowedRec) {
      return sendJSON(res, 403, { error: 'Access denied.' });
    }

    const ext = app.resume_original_name ? path.extname(app.resume_original_name).toLowerCase() : '';
    const filePath = app.resume_stored_name ? path.resolve(UPLOAD_DIR, app.resume_stored_name) : '';
    const hasLocalFile = Boolean(filePath && filePath.startsWith(UPLOAD_DIR) && fs.existsSync(filePath));
    const hasFile = Boolean(hasLocalFile || app.resume_data_base64 || app.resume_drive_url);
    const driveUrl = app.resume_drive_url || '';
    let textContent = app.resume_text || '';
    if (!textContent && hasLocalFile) {
      const parsed = extractTextFromFile(filePath, app.resume_original_name);
      textContent = parsed.text || '';
    }

    return sendJSON(res, 200, {
      id: app.id,
      fullName: app.full_name,
      email: app.email,
      phone: app.phone,
      experienceYears: app.experience_years,
      currentCompany: app.current_company,
      currentLocation: app.current_location,
      noticePeriod: app.notice_period,
      expectedCtc: app.expected_ctc,
      workMode: app.work_mode,
      linkedinUrl: app.linkedin_url,
      coverNote: app.cover_note,
      status: app.status,
      atsScore: app.ats_score,
      jobTitle: app.job_title,
      jobCode: app.job_code,
      jobLocation: app.job_location,
      jobExperience: app.experience_label,
      jobDescription: app.custom_jd || app.job_description,
      jobResponsibilities: app.job_responsibilities,
      originalName: app.resume_original_name || 'No file uploaded',
      ext,
      hasFile,
      driveUrl: driveUrl || null,
      canInlinePdf: (hasLocalFile || Boolean(app.resume_data_base64)) && ext === '.pdf',
      canInlineImage: (hasLocalFile || Boolean(app.resume_data_base64)) && ['.png', '.jpg', '.jpeg', '.webp', '.bmp'].includes(ext),
      textContent: textContent || (!hasLocalFile && !app.resume_data_base64 && app.resume_original_name
        ? (driveUrl ? `Resume file "${app.resume_original_name}" is stored directly in Google Drive (${getNotifyEmail()}). Click "Open in Google Drive" to view or download.` : `Resume file "${app.resume_original_name}" was emailed directly to ${getNotifyEmail()} and is not stored as a binary file in Turso.`)
        : ''),
      emailedTo: (!hasLocalFile && !app.resume_data_base64 && app.resume_original_name) ? getNotifyEmail() : null,
      inlineUrl: (hasLocalFile || app.resume_data_base64) ? `/api/applications/${app.id}/resume?inline=1` : (driveUrl || null),
      downloadUrl: driveUrl || (hasFile ? `/api/applications/${app.id}/resume` : null),
    });
  }

  // ---------- FETCH SINGLE APPLICATION JD ON DEMAND (FAST, AVOIDS LOADING MBs ON LIST PAGES) ----------
  const jdMatch = pathname.match(/^\/api\/applications\/(\d+)\/jd$/);
  if (method === 'GET' && jdMatch) {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const appId = Number(jdMatch[1]);
    const app = await db.prepare(`
      SELECT a.id, a.user_id, a.email, a.current_company, a.custom_jd,
             COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as job_title,
             COALESCE(j.description, '') as job_description
      FROM applications a
      LEFT JOIN jobs j ON j.id = a.job_id
      WHERE a.id = ?
    `).get(appId);
    if (!app) return sendJSON(res, 404, { error: 'Application not found.' });
    const isElevated = session.role === 'admin' || session.role === 'co_admin';
    const isOwner = app.user_id === session.id || app.email.toLowerCase() === session.email.toLowerCase();
    const isAllowedRec = session.role === 'recruiter' && await canRecruiterAccessApp(session, app.id);
    if (!isElevated && !isOwner && !isAllowedRec) {
      return sendJSON(res, 403, { error: 'Access denied.' });
    }
    return sendJSON(res, 200, {
      id: app.id,
      job_title: app.job_title,
      current_company: app.current_company || '',
      jd: app.custom_jd || app.job_description || '',
    });
  }

  // ---------- DOWNLOAD OR INLINE PREVIEW RESUME (PROTECTED) ----------
  const resumeMatch = pathname.match(/^\/api\/applications\/(\d+)\/resume$/);
  if (method === 'GET' && resumeMatch) {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const appId = Number(resumeMatch[1]);
    const app = await db.prepare('SELECT * FROM applications WHERE id = ?').get(appId);
    if (!app) return sendJSON(res, 404, { error: 'Resume file not found.' });
    if (app.resume_drive_url && /^https:\/\/drive\.google\.com\//i.test(app.resume_drive_url)) {
      res.writeHead(302, { Location: app.resume_drive_url });
      return res.end();
    }
    if (!app.resume_stored_name && !app.resume_data_base64) return sendJSON(res, 404, { error: 'Resume file not found.' });
    const isElevated = session.role === 'admin' || session.role === 'co_admin';
    const isOwner = app.user_id === session.id || app.email.toLowerCase() === session.email.toLowerCase();
    const isAllowedRec = session.role === 'recruiter' && await canRecruiterAccessApp(session, app.id);
    if (!isElevated && !isOwner && !isAllowedRec) {
      return sendJSON(res, 403, { error: 'Access denied.' });
    }
    const ext = path.extname(app.resume_original_name || app.resume_stored_name || '').toLowerCase();
    const isInline = searchParams.get('inline') === '1';
    const disposition = isInline ? 'inline' : 'attachment';
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Disposition': `${disposition}; filename="${(app.resume_original_name || 'resume').replace(/"/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
    };
    const filePath = app.resume_stored_name ? path.resolve(UPLOAD_DIR, app.resume_stored_name) : '';
    if (filePath && filePath.startsWith(UPLOAD_DIR) && fs.existsSync(filePath)) {
      res.writeHead(200, headers);
      return fs.createReadStream(filePath).pipe(res);
    }
    if (app.resume_data_base64) {
      const raw = app.resume_data_base64.includes(',') ? app.resume_data_base64.split(',')[1] : app.resume_data_base64;
      const buf = Buffer.from(raw, 'base64');
      res.writeHead(200, headers);
      return res.end(buf);
    }
    return sendJSON(res, 404, { error: 'Stored file missing on server.' });
  }

  // ---------- CANDIDATE PORTAL ENDPOINTS ----------
  if (method === 'GET' && pathname === '/api/candidate/applications') {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const rows = await db.prepare(`
      SELECT ${APP_LIST_COLS_SQL}, COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as job_title,
             CASE WHEN a.custom_role != '' OR j.id IS NULL THEN 'CUSTOM' ELSE j.job_code END as job_code,
             COALESCE(j.department, 'Client / Marketing') as department,
             COALESCE(j.location, a.current_location, '') as job_location,
             COALESCE(j.experience_label, '') as experience_label,
             COALESCE(j.description, '') as job_description,
             COALESCE(j.responsibilities, '') as job_responsibilities
      FROM applications a
      LEFT JOIN jobs j ON j.id = a.job_id
      WHERE a.user_id = ? OR lower(a.email) = ?
      ORDER BY a.id DESC
    `).all(session.id, session.email.toLowerCase());
    return sendJSON(res, 200, { applications: rows });
  }

  if (method === 'GET' && pathname === '/api/candidate/interviews') {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const rows = await db.prepare(`
      SELECT i.*, COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as job_title,
             CASE WHEN a.custom_role != '' OR j.id IS NULL THEN 'CUSTOM' ELSE j.job_code END as job_code,
             a.current_company, a.status as application_status
      FROM interviews i
      JOIN applications a ON a.id = i.application_id
      LEFT JOIN jobs j ON j.id = a.job_id
      WHERE a.user_id = ? OR lower(a.email) = ?
      ORDER BY i.id DESC
    `).all(session.id, session.email.toLowerCase());
    return sendJSON(res, 200, { interviews: rows });
  }

  if (method === 'PUT' && pathname === '/api/candidate/profile') {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    const current = await db.prepare('SELECT * FROM users WHERE id = ?').get(session.id);
    const body = await readJSONBody(req);
    const address = String(body.address ?? current.address ?? '').trim();
    const city = String(body.city ?? current.city ?? '').trim();
    const state = String(body.state ?? current.state ?? '').trim();
    const pincode = String(body.pincode ?? current.pincode ?? '').trim();
    const education = String(body.education ?? current.education ?? '').trim();
    const professionalExp = String(body.professional_experience ?? current.professional_experience ?? '').trim();
    const jobTitles = String(body.job_titles ?? current.job_titles ?? '').trim();
    const visaStatus = String(body.visa_status ?? current.visa_status ?? '').trim();
    const derivedLoc = String(body.location ?? '').trim() || [city, state].filter(Boolean).join(', ') || current.location || '';

    let ssnEncrypted = current.ssn_encrypted || '';
    let ssnLast4 = current.ssn_last4 || '';
    if (body.clearSsn) {
      ssnEncrypted = '';
      ssnLast4 = '';
    } else if (typeof body.ssn === 'string' && body.ssn.trim()) {
      ssnEncrypted = encryptField(body.ssn.trim());
      ssnLast4 = extractSSNLast4(body.ssn.trim());
    }

    await db.prepare(`
      UPDATE users
      SET full_name = ?, phone = ?, location = ?, title = ?, experience_years = ?, skills = ?, linkedin_url = ?,
          address = ?, city = ?, state = ?, pincode = ?, education = ?, professional_experience = ?, job_titles = ?,
          visa_status = ?, ssn_encrypted = ?, ssn_last4 = ?
      WHERE id = ?
    `).run(
      String(body.full_name || current.full_name).trim(),
      String(body.phone ?? current.phone ?? '').trim(),
      derivedLoc,
      String(body.title ?? current.title ?? '').trim(),
      Number(body.experience_years ?? current.experience_years) || 0,
      String(body.skills ?? current.skills ?? '').trim(),
      String(body.linkedin_url ?? current.linkedin_url ?? '').trim(),
      address, city, state, pincode, education, professionalExp, jobTitles,
      visaStatus, ssnEncrypted, ssnLast4,
      session.id
    );
    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').get(session.id);
    return sendJSON(res, 200, { user: sanitizeUser(updated) });
  }

  // ---------- ADMIN GUARD (ADMIN & CO-ADMIN) ----------
  if (pathname.startsWith('/api/admin/')) {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    if (session.role !== 'admin' && session.role !== 'co_admin') return sendJSON(res, 403, { error: 'Admin or Co-Admin access required.' });

    // Single-request Admin Dashboard bootstrap: 1 HTTP call + 1 single Turso db.batch() (~150ms vs 24+ roundtrips!)
    if (method === 'GET' && pathname === '/api/admin/bootstrap') {
      const todayIst = getTodayISTDate();
      const todayEst = getTodayESTDate();
      const [
        ovCountsRes, jobsRes, usersRes, pendingRecRes, pendingCandRes,
        notifRes, activeSessRes, auditRes, liveShiftsRes, closedShiftsRes,
        hrmsShiftsRes, hrmsBreaksRes, hrmsLeavesRes, subsRes, candsRes, staffRes,
      ] = await db.batch([
        {
          sql: `SELECT
                  (SELECT COUNT(*) FROM jobs WHERE status = 'Open') as openRoles,
                  (SELECT COUNT(*) FROM jobs WHERE status = 'Closed') as closedRoles,
                  (SELECT COUNT(*) FROM users) as totalUsers,
                  (SELECT COUNT(*) FROM users WHERE role = 'recruiter' AND approval_status = 'Approved') as recruiters,
                  (SELECT COUNT(*) FROM users WHERE role = 'co_admin') as coAdmins,
                  (SELECT COUNT(*) FROM users WHERE role = 'recruiter' AND approval_status = 'Pending') as pendingRecruiters,
                  (SELECT COUNT(*) FROM users WHERE role = 'candidate' AND approval_status = 'Pending') as pendingCandidates,
                  (SELECT COUNT(*) FROM users WHERE role = 'candidate') as candidates,
                  (SELECT COUNT(*) FROM applications) as totalApps,
                  (SELECT COUNT(*) FROM applications WHERE added_by_recruiter = 1) as recruiterAddedApps,
                  (SELECT COUNT(*) FROM notifications WHERE recipient_role = 'admin' AND is_read = 0) as unreadNotifications,
                  (SELECT COUNT(*) FROM sessions) as activeSessionsCount`,
        },
        { sql: 'SELECT * FROM jobs ORDER BY id DESC' },
        { sql: 'SELECT id, full_name, email, role, approval_status, hrms_access, title, created_at FROM users ORDER BY id DESC' },
        { sql: "SELECT id, full_name, email, phone, title, approval_status, created_at FROM users WHERE role = 'recruiter' AND approval_status IN ('Pending', 'Rejected') ORDER BY CASE WHEN approval_status = 'Pending' THEN 0 ELSE 1 END, id DESC" },
        { sql: "SELECT u.id, u.full_name, u.email, u.phone, u.title, u.approval_status, u.assigned_recruiter_id, u.created_at, (SELECT r.full_name FROM applications a LEFT JOIN users r ON r.id = a.added_by_user_id WHERE a.user_id = u.id ORDER BY a.id ASC LIMIT 1) as submitted_by_name, (SELECT a.added_by_user_id FROM applications a WHERE a.user_id = u.id ORDER BY a.id ASC LIMIT 1) as submitted_by_user_id FROM users u WHERE u.role = 'candidate' AND u.approval_status IN ('Pending', 'Rejected') ORDER BY CASE WHEN u.approval_status = 'Pending' THEN 0 ELSE 1 END, u.id DESC" },
        { sql: "SELECT * FROM notifications WHERE recipient_role = 'admin' ORDER BY is_read ASC, id DESC LIMIT 30" },
        { sql: `SELECT s.id as session_id, s.user_id, s.user_agent, s.created_at as login_at, s.expires_at, u.full_name, u.email, u.role, a.last_seen_at, MAX(0, CAST((julianday('now') - julianday(s.created_at)) * 86400 AS INTEGER)) as active_seconds FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN auth_audit_logs a ON a.session_id = s.id ORDER BY s.id DESC` },
        { sql: 'SELECT * FROM auth_audit_logs ORDER BY id DESC LIMIT 120' },
        { sql: `SELECT s.id, s.user_id, s.employee_name, s.email, s.work_date, s.login_at, s.login_ist, s.status, s.total_break_seconds, MAX(0, CAST((julianday('now') - julianday(s.login_at)) * 86400 AS INTEGER)) as gross_seconds, COALESCE((SELECT MAX(0, CAST((julianday('now') - julianday(b.break_start_at)) * 86400 AS INTEGER)) FROM hrms_breaks b WHERE b.shift_id = s.id AND (b.break_end_at = '' OR b.break_end_at IS NULL) ORDER BY b.id DESC LIMIT 1), 0) as active_break_seconds FROM hrms_shifts s WHERE s.status IN ('Working', 'On Break') ORDER BY s.id DESC` },
        { sql: `SELECT id, user_id, employee_name, email, work_date, login_at, logout_at, login_ist, logout_ist, total_break_seconds, net_work_seconds, status FROM hrms_shifts WHERE status = 'Completed' ORDER BY id DESC LIMIT 40` },
        { sql: `SELECT s.*, (SELECT COUNT(*) FROM hrms_breaks b WHERE b.shift_id = s.id) as break_count, COALESCE((SELECT MAX(0, CAST((julianday('now') - julianday(b.break_start_at)) * 86400 AS INTEGER)) FROM hrms_breaks b WHERE b.shift_id = s.id AND (b.break_end_at = '' OR b.break_end_at IS NULL) ORDER BY b.id DESC LIMIT 1), 0) as active_break_seconds, CASE WHEN s.status IN ('Working', 'On Break') THEN MAX(0, CAST((julianday('now') - julianday(s.login_at)) * 86400 AS INTEGER)) ELSE s.net_work_seconds + s.total_break_seconds END as gross_seconds FROM hrms_shifts s ORDER BY s.id DESC LIMIT 200` },
        { sql: 'SELECT * FROM hrms_breaks ORDER BY id DESC LIMIT 400' },
        { sql: "SELECT * FROM hrms_leaves ORDER BY CASE WHEN status = 'Pending' THEN 0 ELSE 1 END, id DESC LIMIT 300" },
        { sql: `SELECT a.id, a.job_id, a.user_id, a.full_name, a.email, a.phone, a.experience_years, a.current_company, a.current_location, a.notice_period, a.expected_ctc, a.work_mode, a.resume_original_name, CASE WHEN a.resume_original_name != '' OR a.resume_stored_name != '' OR a.resume_drive_url != '' THEN 1 ELSE 0 END as has_resume, a.ats_score, a.status, a.added_by_recruiter, a.added_by_user_id, a.custom_role, a.applied_at, a.updated_at, COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as job_title, CASE WHEN a.custom_role != '' OR j.id IS NULL THEN 'CUSTOM' ELSE j.job_code END as job_code, COALESCE(j.location, a.current_location, '') as job_location, COALESCE(rec.full_name, 'Recruiter') as recruiter_name, COALESCE(rec.email, '') as recruiter_email FROM applications a LEFT JOIN jobs j ON j.id = a.job_id LEFT JOIN users rec ON rec.id = a.added_by_user_id WHERE a.added_by_recruiter = 1 ORDER BY a.applied_at DESC, a.id DESC` },
        { sql: `SELECT u.id, u.full_name, u.email, u.phone, u.location, u.address, u.city, u.state, u.pincode, u.education, u.professional_experience, u.job_titles, u.visa_status, u.ssn_encrypted, u.ssn_last4, u.assigned_recruiter_id, u.assigned_at, u.created_at, rec.full_name as assigned_recruiter_name, rec.email as assigned_recruiter_email, (SELECT COUNT(*) FROM applications a WHERE a.user_id = u.id OR lower(a.email) = lower(u.email)) as application_count, (SELECT COUNT(*) FROM applications a WHERE (a.user_id = u.id OR lower(a.email) = lower(u.email)) AND (a.resume_original_name != '' OR a.resume_stored_name != '' OR a.resume_drive_url != '')) as resume_count, (SELECT a.id FROM applications a WHERE (a.user_id = u.id OR lower(a.email) = lower(u.email)) AND (a.resume_original_name != '' OR a.resume_stored_name != '' OR a.resume_drive_url != '') ORDER BY a.id DESC LIMIT 1) as latest_resume_app_id, (SELECT a.resume_original_name FROM applications a WHERE (a.user_id = u.id OR lower(a.email) = lower(u.email)) AND (a.resume_original_name != '' OR a.resume_stored_name != '' OR a.resume_drive_url != '') ORDER BY a.id DESC LIMIT 1) as latest_resume_name FROM users u LEFT JOIN users rec ON rec.id = u.assigned_recruiter_id WHERE u.role = 'candidate' ORDER BY u.id DESC` },
        { sql: "SELECT id, full_name, email, role, title FROM users WHERE role IN ('recruiter', 'co_admin', 'admin') AND approval_status = 'Approved' ORDER BY CASE WHEN role = 'recruiter' THEN 0 ELSE 1 END, full_name ASC" },
      ]);

      const ov = ovCountsRes.rows[0] || {};
      const liveCheckIns = liveShiftsRes.rows.map((s) => {
        const gross = Number(s.gross_seconds || 0);
        const totalBreak = Number(s.total_break_seconds || 0) + Number(s.active_break_seconds || 0);
        return { ...s, net_live_seconds: Math.max(0, gross - totalBreak) };
      });
      const checkedOutToday = closedShiftsRes.rows.filter((s) => s.work_date === todayIst).length;
      const submissions = subsRes.rows.map((r) => ({ ...r, ...formatEstPartsFromUtc(r.applied_at) }));
      const candidates = candsRes.rows.map((c) => {
        const ssnPlain = c.ssn_encrypted ? decryptField(c.ssn_encrypted) : '';
        const last4 = c.ssn_last4 || extractSSNLast4(ssnPlain);
        return {
          id: c.id, full_name: c.full_name, email: c.email, phone: c.phone || '',
          location: c.location || '', address: c.address || '', city: c.city || '',
          state: c.state || '', pincode: c.pincode || '', education: c.education || '',
          professional_experience: c.professional_experience || '', job_titles: c.job_titles || '',
          visa_status: c.visa_status || '', ssn: ssnPlain, ssn_masked: maskSSN(last4), ssn_last4: last4,
          assigned_recruiter_id: c.assigned_recruiter_id || null,
          assigned_recruiter_name: c.assigned_recruiter_name || '',
          assigned_recruiter_email: c.assigned_recruiter_email || '',
          assigned_at: c.assigned_at || '',
          application_count: Number(c.application_count || 0),
          resume_count: Number(c.resume_count || 0),
          latest_resume_app_id: c.latest_resume_app_id ? Number(c.latest_resume_app_id) : null,
          latest_resume_name: c.latest_resume_name || '',
          created_at: c.created_at,
        };
      });

      return sendJSON(res, 200, {
        user: sanitizeUser(session),
        overview: {
          openRoles: Number(ov.openRoles || 0),
          closedRoles: Number(ov.closedRoles || 0),
          totalUsers: Number(ov.totalUsers || 0),
          recruiters: Number(ov.recruiters || 0),
          coAdmins: Number(ov.coAdmins || 0),
          pendingRecruiters: Number(ov.pendingRecruiters || 0),
          pendingCandidates: Number(ov.pendingCandidates || 0),
          candidates: Number(ov.candidates || 0),
          totalApps: Number(ov.totalApps || 0),
          recruiterAddedApps: Number(ov.recruiterAddedApps || 0),
          unreadNotifications: Number(ov.unreadNotifications || 0),
          activeSessionsCount: Number(ov.activeSessionsCount || 0),
        },
        jobs: jobsRes.rows,
        users: usersRes.rows,
        pendingRecruiters: pendingRecRes.rows,
        pendingCandidates: pendingCandRes.rows,
        notifications: notifRes.rows,
        activity: {
          activeSessions: activeSessRes.rows,
          auditLogs: auditRes.rows,
          liveCheckIns,
          recentCheckOuts: closedShiftsRes.rows,
          checkedOutToday,
          serverNow: new Date().toISOString(),
          todayIst,
          currentSessionId: session.session_id,
        },
        hrms: { shifts: hrmsShiftsRes.rows, breaks: hrmsBreaksRes.rows },
        leaves: hrmsLeavesRes.rows,
        submissions,
        candidates,
        recruiters: staffRes.rows,
        todayEst,
        todayIst,
      });
    }

    if (method === 'GET' && pathname === '/api/admin/overview') {
      const ovRes = await db.prepare(`
        SELECT
          (SELECT COUNT(*) FROM jobs WHERE status = 'Open') as openRoles,
          (SELECT COUNT(*) FROM jobs WHERE status = 'Closed') as closedRoles,
          (SELECT COUNT(*) FROM users) as totalUsers,
          (SELECT COUNT(*) FROM users WHERE role = 'recruiter' AND approval_status = 'Approved') as recruiters,
          (SELECT COUNT(*) FROM users WHERE role = 'co_admin') as coAdmins,
          (SELECT COUNT(*) FROM users WHERE role = 'recruiter' AND approval_status = 'Pending') as pendingRecruiters,
          (SELECT COUNT(*) FROM users WHERE role = 'candidate' AND approval_status = 'Pending') as pendingCandidates,
          (SELECT COUNT(*) FROM users WHERE role = 'candidate') as candidates,
          (SELECT COUNT(*) FROM applications) as totalApps,
          (SELECT COUNT(*) FROM applications WHERE added_by_recruiter = 1) as recruiterAddedApps,
          (SELECT COUNT(*) FROM notifications WHERE recipient_role = 'admin' AND is_read = 0) as unreadNotifications,
          (SELECT COUNT(*) FROM sessions) as activeSessionsCount
      `).get();
      return sendJSON(res, 200, {
        openRoles: Number(ovRes?.openRoles || 0),
        closedRoles: Number(ovRes?.closedRoles || 0),
        totalUsers: Number(ovRes?.totalUsers || 0),
        recruiters: Number(ovRes?.recruiters || 0),
        coAdmins: Number(ovRes?.coAdmins || 0),
        pendingRecruiters: Number(ovRes?.pendingRecruiters || 0),
        pendingCandidates: Number(ovRes?.pendingCandidates || 0),
        candidates: Number(ovRes?.candidates || 0),
        totalApps: Number(ovRes?.totalApps || 0),
        recruiterAddedApps: Number(ovRes?.recruiterAddedApps || 0),
        unreadNotifications: Number(ovRes?.unreadNotifications || 0),
        activeSessionsCount: Number(ovRes?.activeSessionsCount || 0),
      });
    }

    if (method === 'GET' && pathname === '/api/admin/activity') {
      const todayIst = getTodayISTDate();
      const [activeRes, auditRes, liveShiftsRes, closedShiftsRes] = await db.batch([
        {
          sql: `SELECT s.id as session_id, s.user_id, s.user_agent, s.created_at as login_at, s.expires_at,
                       u.full_name, u.email, u.role,
                       a.last_seen_at,
                       MAX(0, CAST((julianday('now') - julianday(s.created_at)) * 86400 AS INTEGER)) as active_seconds
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                LEFT JOIN auth_audit_logs a ON a.session_id = s.id
                ORDER BY s.id DESC`,
          args: [],
        },
        {
          sql: `SELECT id, user_id, session_id, email, full_name, role, user_agent, login_at, last_seen_at, logout_at,
                       CASE WHEN status = 'Active' THEN MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER)) ELSE duration_seconds END as duration_seconds,
                       status
                FROM auth_audit_logs
                ORDER BY id DESC
                LIMIT 100`,
          args: [],
        },
        {
          sql: `SELECT s.*,
                       COALESCE((SELECT MAX(0, CAST((julianday('now') - julianday(b.break_start_at)) * 86400 AS INTEGER)) FROM hrms_breaks b WHERE b.shift_id = s.id AND (b.break_end_at = '' OR b.break_end_at IS NULL) ORDER BY b.id DESC LIMIT 1), 0) as active_break_seconds,
                       MAX(0, CAST((julianday('now') - julianday(s.login_at)) * 86400 AS INTEGER)) as gross_seconds
                FROM hrms_shifts s
                WHERE s.status IN ('Working', 'On Break')
                ORDER BY s.id DESC`,
          args: [],
        },
        {
          sql: `SELECT * FROM hrms_shifts
                WHERE status = 'Logged Out'
                ORDER BY id DESC
                LIMIT 60`,
          args: [],
        },
      ]);

      const checkedOutToday = closedShiftsRes.rows.filter((s) => s.work_date === todayIst).length;

      return sendJSON(res, 200, {
        activeSessions: activeRes.rows,
        auditLogs: auditRes.rows,
        liveCheckIns: liveShiftsRes.rows,
        recentCheckOuts: closedShiftsRes.rows,
        checkedOutToday,
        todayIst,
      });
    }

    if (method === 'POST' && pathname === '/api/admin/sessions/cleanup-duplicates') {
      // Keep the newest session per user (and always preserve the caller's own current session!)
      const all = await db.prepare('SELECT id, user_id FROM sessions ORDER BY id DESC').all();
      const keepIds = new Set([session.session_id]);
      const seenUsers = new Set([session.id]);
      const toRemove = [];
      for (const r of all) {
        if (keepIds.has(r.id)) continue;
        if (!seenUsers.has(r.user_id)) {
          seenUsers.add(r.user_id);
          keepIds.add(r.id);
        } else {
          toRemove.push(r.id);
        }
      }
      if (toRemove.length) {
        const ph = toRemove.map(() => '?').join(',');
        await db.batch([
          {
            sql: `UPDATE auth_audit_logs
                  SET status = 'Revoked', logout_at = datetime('now'), last_seen_at = datetime('now'),
                      duration_seconds = MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER))
                  WHERE session_id IN (${ph}) AND status = 'Active'`,
            args: toRemove,
          },
          { sql: `DELETE FROM sessions WHERE id IN (${ph})`, args: toRemove },
        ]);
        toRemove.forEach((id) => heartbeatCache.delete(id));
      }
      return sendJSON(res, 200, { ok: true, removed: toRemove.length });
    }

    const adminSessMatch = pathname.match(/^\/api\/admin\/sessions\/(\d+)$/);
    if (method === 'DELETE' && adminSessMatch) {
      const sid = Number(adminSessMatch[1]);
      const targetSess = await db.prepare('SELECT id, user_id FROM sessions WHERE id = ?').get(sid);
      heartbeatCache.delete(sid);
      await db.batch([
        {
          sql: `UPDATE auth_audit_logs
                SET status = 'Revoked',
                    logout_at = datetime('now'),
                    last_seen_at = datetime('now'),
                    duration_seconds = MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER))
                WHERE session_id = ? AND status = 'Active'`,
          args: [sid],
        },
        { sql: 'DELETE FROM sessions WHERE id = ?', args: [sid] },
      ]);
      if (targetSess) {
        const rem = (await db.prepare('SELECT COUNT(*) as c FROM sessions WHERE user_id = ?').get(targetSess.user_id)).c;
        if (!rem) await closeUserActiveHrmsShift(targetSess.user_id);
      }
      return sendJSON(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/admin/notifications') {
      const notifications = await db.prepare("SELECT * FROM notifications WHERE recipient_role = 'admin' ORDER BY id DESC LIMIT 30").all();
      const unreadCount = notifications.filter((n) => !n.is_read).length;
      return sendJSON(res, 200, { notifications, unreadCount });
    }

    if (method === 'POST' && pathname === '/api/admin/notifications/read-all') {
      await db.prepare("UPDATE notifications SET is_read = 1 WHERE recipient_role = 'admin'").run();
      return sendJSON(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/admin/pending-recruiters') {
      const requests = await db.prepare(`
        SELECT id, full_name, email, phone, title, approval_status, created_at
        FROM users
        WHERE role = 'recruiter' AND approval_status IN ('Pending', 'Rejected')
        ORDER BY CASE WHEN approval_status = 'Pending' THEN 0 ELSE 1 END, id DESC
      `).all();
      return sendJSON(res, 200, { requests });
    }

    if (method === 'GET' && pathname === '/api/admin/pending-candidates') {
      const requests = await db.prepare(`
        SELECT u.id, u.full_name, u.email, u.phone, u.title, u.approval_status, u.assigned_recruiter_id, u.created_at,
               (SELECT r.full_name FROM applications a LEFT JOIN users r ON r.id = a.added_by_user_id WHERE a.user_id = u.id ORDER BY a.id ASC LIMIT 1) as submitted_by_name,
               (SELECT a.added_by_user_id FROM applications a WHERE a.user_id = u.id ORDER BY a.id ASC LIMIT 1) as submitted_by_user_id
        FROM users u
        WHERE u.role = 'candidate' AND u.approval_status IN ('Pending', 'Rejected')
        ORDER BY CASE WHEN u.approval_status = 'Pending' THEN 0 ELSE 1 END, u.id DESC
      `).all();
      return sendJSON(res, 200, { requests });
    }

    const candApprovalMatch = pathname.match(/^\/api\/admin\/candidates\/(\d+)\/approval$/);
    if (method === 'PATCH' && candApprovalMatch) {
      const targetId = Number(candApprovalMatch[1]);
      const target = await db.prepare("SELECT id, full_name, email FROM users WHERE id = ? AND role = 'candidate'").get(targetId);
      if (!target) return sendJSON(res, 404, { error: 'Candidate not found.' });
      const body = await readJSONBody(req);
      const nextStatus = body.status === 'Approved' ? 'Approved' : (body.status === 'Rejected' ? 'Rejected' : null);
      if (!nextStatus) return sendJSON(res, 400, { error: 'Status must be Approved or Rejected.' });
      const assignId = body.assignedRecruiterId ? Number(body.assignedRecruiterId) : null;
      const assignedAt = (nextStatus === 'Approved' && assignId) ? new Date().toISOString().replace('T', ' ').slice(0, 19) : '';
      if (nextStatus === 'Approved' && assignId) {
        await db.batch([
          { sql: 'UPDATE users SET approval_status = ?, assigned_recruiter_id = ?, assigned_at = ? WHERE id = ?', args: [nextStatus, assignId, assignedAt, targetId] },
          { sql: 'UPDATE notifications SET is_read = 1 WHERE related_user_id = ?', args: [targetId] },
        ]);
      } else {
        await db.batch([
          { sql: 'UPDATE users SET approval_status = ? WHERE id = ?', args: [nextStatus, targetId] },
          { sql: 'UPDATE notifications SET is_read = 1 WHERE related_user_id = ?', args: [targetId] },
        ]);
      }
      return sendJSON(res, 200, { ok: true, status: nextStatus, assignedRecruiterId: assignId });
    }

    const approvalMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/approval$/);
    if (method === 'PATCH' && approvalMatch) {
      const body = await readJSONBody(req);
      const nextStatus = body.status === 'Approved' ? 'Approved' : (body.status === 'Rejected' ? 'Rejected' : null);
      if (!nextStatus) return sendJSON(res, 400, { error: 'Status must be Approved or Rejected.' });
      const targetId = Number(approvalMatch[1]);
      const target = await db.prepare('SELECT id, full_name, email FROM users WHERE id = ?').get(targetId);
      if (!target) return sendJSON(res, 404, { error: 'User not found.' });
      await db.prepare('UPDATE users SET approval_status = ? WHERE id = ?').run(nextStatus, targetId);
      await db.prepare('UPDATE notifications SET is_read = 1 WHERE related_user_id = ?').run(targetId);
      console.log(`[ADMIN ACTION] Recruiter ${target.email} marked ${nextStatus} by ${session.email}`);
      return sendJSON(res, 200, { ok: true, status: nextStatus });
    }

    if (method === 'GET' && pathname === '/api/admin/jobs') {
      const jobs = await db.prepare('SELECT * FROM jobs ORDER BY id DESC').all();
      return sendJSON(res, 200, { jobs });
    }

    if (method === 'POST' && pathname === '/api/admin/jobs') {
      const body = await readJSONBody(req);
      const title = String(body.title || '').trim();
      const department = String(body.department || '').trim();
      const location = String(body.location || '').trim();
      const exp = String(body.experienceLabel || '2+ Years').trim();
      const desc = String(body.description || '').trim();
      const resp = String(body.responsibilities || '').trim() || 'Collaborate across product and engineering.|Ship high-quality deliverables.|Maintain clear documentation.';
      if (!title || !department || !location || !desc) {
        return sendJSON(res, 400, { error: 'Title, department, location, and description are required.' });
      }
      const codePrefix = department.replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase() || 'JOB';
      const nextNum = (await db.prepare('SELECT COALESCE(MAX(id), 0) + 1 as n FROM jobs').get()).n;
      const jobCode = `${codePrefix}-2026-${String(nextNum).padStart(2, '0')}`;
      const r = await db.prepare(`
        INSERT INTO jobs (job_code, title, department, location, employment_type, experience_label, compensation, status, description, responsibilities)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?)
      `).run(jobCode, title, department, location, body.employmentType || 'Full-Time', exp, body.compensation || 'Undisclosed', desc, resp);
      const job = await db.prepare('SELECT * FROM jobs WHERE id = ?').get(r.lastInsertRowid);
      return sendJSON(res, 201, { job });
    }

    const adminJobMatch = pathname.match(/^\/api\/admin\/jobs\/(\d+)$/);
    if (method === 'PATCH' && adminJobMatch) {
      const body = await readJSONBody(req);
      const jobStatus = body.status === 'Closed' ? 'Closed' : 'Open';
      await db.prepare('UPDATE jobs SET status = ? WHERE id = ?').run(jobStatus, Number(adminJobMatch[1]));
      return sendJSON(res, 200, { ok: true, status: jobStatus });
    }

    if (method === 'DELETE' && adminJobMatch) {
      await db.prepare('DELETE FROM jobs WHERE id = ?').run(Number(adminJobMatch[1]));
      return sendJSON(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/admin/users') {
      const users = await db.prepare('SELECT id, full_name, email, role, approval_status, hrms_access, title, location, two_fa_enabled, created_at FROM users ORDER BY id DESC').all();
      return sendJSON(res, 200, { users });
    }

    const hrmsGrantMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/hrms$/);
    if (method === 'PATCH' && hrmsGrantMatch) {
      const body = await readJSONBody(req);
      const targetId = Number(hrmsGrantMatch[1]);
      const enabled = body.enabled ? 1 : 0;
      const target = await db.prepare('SELECT id, full_name, email FROM users WHERE id = ?').get(targetId);
      if (!target) return sendJSON(res, 404, { error: 'User not found.' });
      await db.prepare('UPDATE users SET hrms_access = ? WHERE id = ?').run(enabled, targetId);
      return sendJSON(res, 200, { ok: true, hrms_access: Boolean(enabled) });
    }

    if (method === 'GET' && pathname === '/api/admin/submissions') {
      const recruiterIdParam = searchParams.get('recruiterId');
      const recFilterId = recruiterIdParam && /^\d+$/.test(recruiterIdParam) ? Number(recruiterIdParam) : null;
      // Fast projection: NEVER scan resume_data_base64 blobs or download multi-MB custom_jd/description on list loads.
      // Single JD loads on demand via GET /api/applications/:id/jd.
      const baseSql = `
        SELECT a.id, a.job_id, a.user_id, a.full_name, a.email, a.phone, a.experience_years,
               a.current_company, a.current_location, a.notice_period, a.expected_ctc, a.work_mode,
               a.resume_original_name,
               CASE WHEN a.resume_original_name != '' OR a.resume_stored_name != '' OR a.resume_drive_url != '' THEN 1 ELSE 0 END as has_resume,
               a.ats_score, a.status, a.added_by_recruiter, a.added_by_user_id,
               a.custom_role, a.applied_at, a.updated_at,
               COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as job_title,
               CASE WHEN a.custom_role != '' OR j.id IS NULL THEN 'CUSTOM' ELSE j.job_code END as job_code,
               COALESCE(j.location, a.current_location, '') as job_location,
               COALESCE(rec.full_name, 'Recruiter') as recruiter_name,
               COALESCE(rec.email, '') as recruiter_email
        FROM applications a
        LEFT JOIN jobs j ON j.id = a.job_id
        LEFT JOIN users rec ON rec.id = a.added_by_user_id
        WHERE a.added_by_recruiter = 1 ${recFilterId ? 'AND a.added_by_user_id = ?' : ''}
        ORDER BY a.applied_at DESC, a.id DESC
      `;
      const rows = recFilterId
        ? await db.prepare(baseSql).all(recFilterId)
        : await db.prepare(baseSql).all();
      const enriched = rows.map((r) => ({ ...r, ...formatEstPartsFromUtc(r.applied_at) }));
      return sendJSON(res, 200, { submissions: enriched, todayEst: getTodayESTDate(), todayIst: getTodayISTDate() });
    }

    if (method === 'GET' && pathname === '/api/admin/hrms/shifts') {
      const shifts = await db.prepare(`
        SELECT s.*,
               (SELECT COUNT(*) FROM hrms_breaks b WHERE b.shift_id = s.id) as break_count,
               COALESCE((SELECT MAX(0, CAST((julianday('now') - julianday(b.break_start_at)) * 86400 AS INTEGER)) FROM hrms_breaks b WHERE b.shift_id = s.id AND (b.break_end_at = '' OR b.break_end_at IS NULL) ORDER BY b.id DESC LIMIT 1), 0) as active_break_seconds,
               CASE WHEN s.status IN ('Working', 'On Break') THEN MAX(0, CAST((julianday('now') - julianday(s.login_at)) * 86400 AS INTEGER)) ELSE s.net_work_seconds + s.total_break_seconds END as gross_seconds
        FROM hrms_shifts s
        ORDER BY s.id DESC
        LIMIT 200
      `).all();
      const breaks = await db.prepare('SELECT * FROM hrms_breaks ORDER BY id DESC LIMIT 400').all();
      return sendJSON(res, 200, { shifts, breaks });
    }

    const adminHrmsLogoutMatch = pathname.match(/^\/api\/admin\/hrms\/shifts\/(\d+)\/logout$/);
    if (method === 'POST' && adminHrmsLogoutMatch) {
      const shiftId = Number(adminHrmsLogoutMatch[1]);
      const sh = await db.prepare("SELECT id, user_id FROM hrms_shifts WHERE id = ? AND status IN ('Working', 'On Break')").get(shiftId);
      if (!sh) return sendJSON(res, 404, { error: 'Active shift not found.' });
      const ist = getCurrentISTString();
      const [, totalRes, grossRes] = await db.batch([
        {
          sql: `UPDATE hrms_breaks
                SET break_end_at = datetime('now'),
                    break_end_ist = ?,
                    duration_seconds = MAX(0, CAST((julianday('now') - julianday(break_start_at)) * 86400 AS INTEGER))
                WHERE shift_id = ? AND (break_end_at = '' OR break_end_at IS NULL)`,
          args: [ist, shiftId],
        },
        { sql: 'SELECT COALESCE(SUM(duration_seconds), 0) as s FROM hrms_breaks WHERE shift_id = ?', args: [shiftId] },
        { sql: "SELECT MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER)) as g FROM hrms_shifts WHERE id = ?", args: [shiftId] },
      ]);
      const totalBreak = Number(totalRes.rows[0]?.s || 0);
      const netWork = Math.max(0, Number(grossRes.rows[0]?.g || 0) - totalBreak);
      await db.batch([
        {
          sql: `UPDATE hrms_shifts
                SET status = 'Logged Out', logout_at = datetime('now'), logout_ist = ?, total_break_seconds = ?, net_work_seconds = ?
                WHERE id = ?`,
          args: [ist, totalBreak, netWork, shiftId],
        },
        { sql: "UPDATE attendance_logs SET check_out_ist = ?, status = 'Completed' WHERE notes = ?", args: [ist, `HRMS Shift #${shiftId}`] },
      ]);
      return sendJSON(res, 200, { ok: true, logoutIst: ist, totalBreakSeconds: totalBreak, netWorkSeconds: netWork });
    }

    if (method === 'GET' && pathname === '/api/admin/hrms/export.csv') {
      const shifts = await db.prepare('SELECT * FROM hrms_shifts ORDER BY id DESC').all();
      return sendCSV(res, 'ascenso_hrms_shifts_ist.csv', [
        ['ID', 'Employee', 'Email', 'Department', 'Work Date', 'Login (IST)', 'Logout (IST)', 'Total Break (sec)', 'Net Work (sec)', 'Status', 'Notes'],
        ...shifts.map((s) => [s.id, s.employee_name, s.email, s.department, s.work_date, s.login_ist, s.logout_ist, s.total_break_seconds, s.net_work_seconds, s.status, s.notes]),
      ]);
    }

    if (method === 'GET' && pathname === '/api/admin/hrms/leaves') {
      const leaves = await db.prepare('SELECT * FROM hrms_leaves ORDER BY CASE WHEN status = \'Pending\' THEN 0 ELSE 1 END, id DESC LIMIT 200').all();
      return sendJSON(res, 200, { leaves });
    }

    if (method === 'GET' && pathname === '/api/admin/hrms/leaves/export.csv') {
      const leaves = await db.prepare('SELECT * FROM hrms_leaves ORDER BY id DESC').all();
      return sendCSV(res, 'ascenso_hrms_leaves.csv', [
        ['ID', 'Employee', 'Email', 'Leave Type', 'Start Date', 'End Date', 'Days', 'Reason', 'Status', 'Admin Note', 'Reviewed By', 'Reviewed At', 'Requested At'],
        ...leaves.map((l) => [l.id, l.employee_name, l.email, l.leave_type, l.start_date, l.end_date, l.total_days, l.reason, l.status, l.admin_note, l.reviewed_by_name, l.reviewed_at, l.created_at]),
      ]);
    }

    if (method === 'GET' && pathname === '/api/admin/hrms/incentives') {
      if (session.role !== 'admin') {
        return sendJSON(res, 403, { error: 'Only primary Admin can view payable incentives.' });
      }
      const month = normalizeMonthParam(url.searchParams.get('month'));
      const report = await buildAdminIncentivesReport(month);
      return sendJSON(res, 200, report);
    }

    if (method === 'GET' && pathname === '/api/admin/hrms/incentives/export.csv') {
      if (session.role !== 'admin') {
        return sendJSON(res, 403, { error: 'Only primary Admin can export payable incentives.' });
      }
      const month = normalizeMonthParam(url.searchParams.get('month'));
      const report = await buildAdminIncentivesReport(month);
      return sendCSV(res, `ascenso_attendance_incentives_${month}.csv`, [
        ['Month', 'Recruiter', 'Email', 'Role', 'Present Days', 'Leave Days', 'Net Work (hrs)', 'Total Submissions', 'Payable (Cap 25)', 'Above Cap (Unpaid)', 'Rate (INR)', 'Payout (INR)'],
        ...report.rows.map((r) => [
          month,
          r.full_name,
          r.email,
          r.role,
          r.present_days,
          r.leave_days,
          (r.total_work_seconds / 3600).toFixed(2),
          r.total_submissions,
          r.payable_submissions,
          r.above_cap_submissions,
          r.rate_inr,
          r.payout_inr,
        ]),
      ]);
    }

    const adminLeaveMatch = pathname.match(/^\/api\/admin\/hrms\/leaves\/(\d+)$/);
    if (method === 'PATCH' && adminLeaveMatch) {
      const leaveId = Number(adminLeaveMatch[1]);
      const target = await db.prepare('SELECT * FROM hrms_leaves WHERE id = ?').get(leaveId);
      if (!target) return sendJSON(res, 404, { error: 'Leave request not found.' });
      const body = await readJSONBody(req);
      const nextStatus = body.status === 'Approved' ? 'Approved' : (body.status === 'Rejected' ? 'Rejected' : null);
      if (!nextStatus) return sendJSON(res, 400, { error: 'Status must be Approved or Rejected.' });
      const adminNote = String(body.adminNote || '').trim();
      const reviewedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
      await db.prepare(`
        UPDATE hrms_leaves
        SET status = ?, admin_note = ?, reviewed_by_name = ?, reviewed_at = ?
        WHERE id = ?
      `).run(nextStatus, adminNote, session.full_name, reviewedAt, leaveId);
      return sendJSON(res, 200, { ok: true, status: nextStatus });
    }

    if (method === 'POST' && pathname === '/api/admin/users') {
      const body = await readJSONBody(req);
      const fullName = String(body.fullName || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const allowedRoles = session.role === 'admin' ? ['admin', 'co_admin', 'recruiter', 'candidate'] : ['recruiter', 'candidate'];
      const role = allowedRoles.includes(body.role) ? body.role : 'recruiter';
      const title = String(body.title || '').trim();
      if (!fullName || !email || !email.includes('@') || password.length < 8) {
        return sendJSON(res, 400, { error: 'Full name, valid email, and password (min 8 chars) are required.' });
      }
      if (await db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email)) {
        return sendJSON(res, 409, { error: 'An account with this email already exists.' });
      }
      const defaultTitle = role === 'admin' ? 'Administrator' : (role === 'co_admin' ? 'Co-Administrator' : (role === 'recruiter' ? 'Recruiter' : 'Candidate'));
      const hrmsAccess = body.hrmsAccess === false ? 0 : 1;
      const r = await db.prepare(`
        INSERT INTO users (full_name, email, password_hash, role, approval_status, hrms_access, title)
        VALUES (?, ?, ?, ?, 'Approved', ?, ?)
      `).run(fullName, email, hashPassword(password), role, hrmsAccess, title || defaultTitle);
      const user = await db.prepare('SELECT id, full_name, email, role, approval_status, hrms_access, title, two_fa_enabled, created_at FROM users WHERE id = ?').get(r.lastInsertRowid);
      return sendJSON(res, 201, { user });
    }

    const adminUserMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
    if (method === 'PATCH' && adminUserMatch) {
      const targetId = Number(adminUserMatch[1]);
      const target = await db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
      if (!target) return sendJSON(res, 404, { error: 'User not found.' });
      if (session.role === 'co_admin' && target.role === 'admin') {
        return sendJSON(res, 403, { error: 'Only a primary Admin can edit another Admin account.' });
      }

      const body = await readJSONBody(req);
      const nextName = String(body.fullName ?? target.full_name).trim();
      const nextEmail = String(body.email ?? target.email).trim().toLowerCase();
      const nextTitle = String(body.title ?? target.title).trim();
      const validRoles = session.role === 'admin' ? ['admin', 'co_admin', 'recruiter', 'candidate'] : ['recruiter', 'candidate', 'co_admin'];
      const nextRole = validRoles.includes(body.role) ? body.role : target.role;
      const nextApproval = ['Approved', 'Pending', 'Rejected'].includes(body.approvalStatus) ? body.approvalStatus : target.approval_status;
      const nextHrms = typeof body.hrmsAccess === 'boolean' ? (body.hrmsAccess ? 1 : 0) : target.hrms_access;

      if (!nextName || !nextEmail || !nextEmail.includes('@')) {
        return sendJSON(res, 400, { error: 'Valid name and email are required.' });
      }
      if (nextEmail !== target.email.toLowerCase()) {
        const dup = await db.prepare('SELECT id FROM users WHERE lower(email) = ? AND id != ?').get(nextEmail, targetId);
        if (dup) return sendJSON(res, 409, { error: 'Another user already uses that email.' });
      }
      if (targetId === session.id && nextRole !== target.role) {
        return sendJSON(res, 400, { error: 'You cannot demote your own active account role.' });
      }

      await db.prepare(`
        UPDATE users
        SET full_name = ?, email = ?, title = ?, role = ?, approval_status = ?, hrms_access = ?
        WHERE id = ?
      `).run(nextName, nextEmail, nextTitle, nextRole, nextApproval, nextHrms, targetId);

      if (body.newPassword && String(body.newPassword).length > 0) {
        if (String(body.newPassword).length < 8) {
          return sendJSON(res, 400, { error: 'New password must be at least 8 characters.' });
        }
        await db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(String(body.newPassword)), targetId);
      }

      const updated = await db.prepare('SELECT id, full_name, email, role, approval_status, hrms_access, title, two_fa_enabled, created_at FROM users WHERE id = ?').get(targetId);
      return sendJSON(res, 200, { user: updated });
    }

    if (method === 'DELETE' && adminUserMatch) {
      const targetId = Number(adminUserMatch[1]);
      if (targetId === session.id) return sendJSON(res, 400, { error: 'You cannot delete your own active admin account.' });
      const target = await db.prepare('SELECT role FROM users WHERE id = ?').get(targetId);
      if (target && target.role === 'admin' && session.role !== 'admin') {
        return sendJSON(res, 403, { error: 'Only a primary Admin can delete another Admin account.' });
      }
      await db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
      return sendJSON(res, 200, { ok: true });
    }

    // ---------- ADMIN CANDIDATE PROFILES & RECRUITER ASSIGNMENT ----------
    const adminCandResumesMatch = pathname.match(/^\/api\/admin\/candidates\/(\d+)\/resumes$/);
    if (method === 'GET' && adminCandResumesMatch) {
      const candId = Number(adminCandResumesMatch[1]);
      const cand = await db.prepare("SELECT id, full_name, email FROM users WHERE id = ? AND role = 'candidate'").get(candId);
      if (!cand) return sendJSON(res, 404, { error: 'Candidate profile not found.' });
      const rows = await db.prepare(`
        SELECT a.id, a.resume_original_name, a.resume_drive_url, a.current_company, a.applied_at, a.ats_score,
               COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as job_title
        FROM applications a
        LEFT JOIN jobs j ON j.id = a.job_id
        WHERE (a.user_id = ? OR lower(a.email) = lower(?))
          AND (
            (a.resume_data_base64 IS NOT NULL AND length(a.resume_data_base64) > 0)
            OR (a.resume_stored_name IS NOT NULL AND length(a.resume_stored_name) > 0)
            OR (a.resume_drive_url IS NOT NULL AND length(a.resume_drive_url) > 0)
          )
        ORDER BY a.id DESC
      `).all(cand.id, cand.email);
      const resumes = rows.map((r) => {
        const driveUrl = (r.resume_drive_url && /^https:\/\/drive\.google\.com\//i.test(r.resume_drive_url)) ? r.resume_drive_url : null;
        return {
          id: r.id,
          file_name: r.resume_original_name || `resume_${r.id}`,
          job_title: r.job_title,
          current_company: r.current_company || '',
          ats_score: r.ats_score,
          applied_at: r.applied_at,
          ...formatEstPartsFromUtc(r.applied_at),
          downloadUrl: driveUrl || `/api/applications/${r.id}/resume`,
          inlineUrl: driveUrl || `/api/applications/${r.id}/resume?inline=1`,
        };
      });
      return sendJSON(res, 200, { candidate: cand, resumes });
    }

    if (method === 'GET' && pathname === '/api/admin/candidates') {
      const [candRes, recRes] = await db.batch([
        {
          sql: `SELECT u.id, u.full_name, u.email, u.phone, u.location, u.address, u.city, u.state, u.pincode,
                       u.education, u.professional_experience, u.job_titles, u.visa_status,
                       u.ssn_encrypted, u.ssn_last4, u.assigned_recruiter_id, u.assigned_at, u.created_at,
                       rec.full_name as assigned_recruiter_name, rec.email as assigned_recruiter_email,
                       (SELECT COUNT(*) FROM applications a WHERE a.user_id = u.id OR lower(a.email) = lower(u.email)) as application_count,
                       (SELECT COUNT(*) FROM applications a WHERE (a.user_id = u.id OR lower(a.email) = lower(u.email)) AND (a.resume_original_name != '' OR a.resume_stored_name != '' OR a.resume_drive_url != '')) as resume_count,
                       (SELECT a.id FROM applications a WHERE (a.user_id = u.id OR lower(a.email) = lower(u.email)) AND (a.resume_original_name != '' OR a.resume_stored_name != '' OR a.resume_drive_url != '') ORDER BY a.id DESC LIMIT 1) as latest_resume_app_id,
                       (SELECT a.resume_original_name FROM applications a WHERE (a.user_id = u.id OR lower(a.email) = lower(u.email)) AND (a.resume_original_name != '' OR a.resume_stored_name != '' OR a.resume_drive_url != '') ORDER BY a.id DESC LIMIT 1) as latest_resume_name
                FROM users u
                LEFT JOIN users rec ON rec.id = u.assigned_recruiter_id
                WHERE u.role = 'candidate'
                ORDER BY u.id DESC`,
        },
        {
          sql: `SELECT id, full_name, email, role, title
                FROM users
                WHERE role IN ('recruiter', 'co_admin', 'admin') AND approval_status = 'Approved'
                ORDER BY CASE WHEN role = 'recruiter' THEN 0 ELSE 1 END, full_name ASC`,
        },
      ]);
      const candidates = candRes.rows.map((c) => {
        const ssnPlain = c.ssn_encrypted ? decryptField(c.ssn_encrypted) : '';
        const last4 = c.ssn_last4 || extractSSNLast4(ssnPlain);
        return {
          id: c.id,
          full_name: c.full_name,
          email: c.email,
          phone: c.phone || '',
          location: c.location || '',
          address: c.address || '',
          city: c.city || '',
          state: c.state || '',
          pincode: c.pincode || '',
          education: c.education || '',
          professional_experience: c.professional_experience || '',
          job_titles: c.job_titles || '',
          visa_status: c.visa_status || '',
          ssn: ssnPlain,
          ssn_masked: maskSSN(last4),
          ssn_last4: last4,
          assigned_recruiter_id: c.assigned_recruiter_id || null,
          assigned_recruiter_name: c.assigned_recruiter_name || '',
          assigned_recruiter_email: c.assigned_recruiter_email || '',
          assigned_at: c.assigned_at || '',
          application_count: Number(c.application_count || 0),
          resume_count: Number(c.resume_count || 0),
          latest_resume_app_id: c.latest_resume_app_id ? Number(c.latest_resume_app_id) : null,
          latest_resume_name: c.latest_resume_name || '',
          created_at: c.created_at,
        };
      });
      return sendJSON(res, 200, {
        candidates,
        recruiters: recRes.rows,
        totalCount: candidates.length,
        withResumeCount: candidates.filter((c) => c.resume_count > 0).length,
      });
    }

    if (method === 'POST' && pathname === '/api/admin/candidates') {
      const body = await readJSONBody(req);
      const fullName = String(body.fullName || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      if (!fullName || !email || !email.includes('@')) {
        return sendJSON(res, 400, { error: 'Full name and valid email are required.' });
      }
      if (await db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email)) {
        return sendJSON(res, 409, { error: 'An account with this email already exists.' });
      }
      const phone = String(body.phone || '').trim();
      const address = String(body.address || '').trim();
      const city = String(body.city || '').trim();
      const state = String(body.state || '').trim();
      const pincode = String(body.pincode || '').trim();
      const education = String(body.education || '').trim();
      const professionalExp = String(body.professionalExperience || '').trim();
      const jobTitles = String(body.jobTitles || '').trim();
      const visaStatus = String(body.visaStatus || '').trim();
      const ssnRaw = String(body.ssn || '').trim();
      const ssnEncrypted = ssnRaw ? encryptField(ssnRaw) : '';
      const ssnLast4 = ssnRaw ? extractSSNLast4(ssnRaw) : '';
      const locationStr = [city, state].filter(Boolean).join(', ');
      const assignedRecruiterId = body.assignedRecruiterId ? Number(body.assignedRecruiterId) : null;
      const assignedAt = assignedRecruiterId ? new Date().toISOString().replace('T', ' ').slice(0, 19) : '';
      const providedPass = String(body.password || '').trim();
      const tempPassword = providedPass.length >= 8 ? providedPass : `Asc@${randomToken(4)}`;
      if (providedPass && providedPass.length < 8) {
        return sendJSON(res, 400, { error: 'Password must be at least 8 characters.' });
      }
      const r = await db.prepare(`
        INSERT INTO users (
          full_name, email, password_hash, role, approval_status, hrms_access, title,
          phone, location, address, city, state, pincode,
          education, professional_experience, job_titles, visa_status,
          ssn_encrypted, ssn_last4, assigned_recruiter_id, assigned_at
        )
        VALUES (?, ?, ?, 'candidate', 'Approved', 0, 'Candidate', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        fullName, email, hashPassword(tempPassword),
        phone, locationStr, address, city, state, pincode,
        education, professionalExp, jobTitles, visaStatus,
        ssnEncrypted, ssnLast4, assignedRecruiterId, assignedAt
      );
      return sendJSON(res, 201, {
        id: r.lastInsertRowid,
        tempPassword: providedPass.length >= 8 ? '' : tempPassword,
      });
    }

    const adminCandAssignMatch = pathname.match(/^\/api\/admin\/candidates\/(\d+)\/assign$/);
    if (method === 'PATCH' && adminCandAssignMatch) {
      const targetId = Number(adminCandAssignMatch[1]);
      const target = await db.prepare("SELECT id FROM users WHERE id = ? AND role = 'candidate'").get(targetId);
      if (!target) return sendJSON(res, 404, { error: 'Candidate not found.' });
      const body = await readJSONBody(req);
      const nextRecId = body.assignedRecruiterId ? Number(body.assignedRecruiterId) : null;
      if (nextRecId) {
        const rec = await db.prepare("SELECT id, full_name FROM users WHERE id = ? AND role IN ('recruiter', 'co_admin', 'admin')").get(nextRecId);
        if (!rec) return sendJSON(res, 400, { error: 'Selected recruiter not found.' });
      }
      const assignedAt = nextRecId ? new Date().toISOString().replace('T', ' ').slice(0, 19) : '';
      await db.prepare('UPDATE users SET assigned_recruiter_id = ?, assigned_at = ? WHERE id = ?').run(nextRecId, assignedAt, targetId);
      return sendJSON(res, 200, { ok: true, assignedRecruiterId: nextRecId, assignedAt });
    }

    const adminCandMatch = pathname.match(/^\/api\/admin\/candidates\/(\d+)$/);
    if (method === 'PATCH' && adminCandMatch) {
      const targetId = Number(adminCandMatch[1]);
      const target = await db.prepare("SELECT * FROM users WHERE id = ? AND role = 'candidate'").get(targetId);
      if (!target) return sendJSON(res, 404, { error: 'Candidate not found.' });
      const body = await readJSONBody(req);
      const fullName = String(body.fullName ?? target.full_name).trim();
      const email = String(body.email ?? target.email).trim().toLowerCase();
      if (!fullName || !email || !email.includes('@')) {
        return sendJSON(res, 400, { error: 'Valid full name and email are required.' });
      }
      if (email !== target.email.toLowerCase()) {
        const dup = await db.prepare('SELECT id FROM users WHERE lower(email) = ? AND id != ?').get(email, targetId);
        if (dup) return sendJSON(res, 409, { error: 'Another user already uses that email.' });
      }
      const phone = String(body.phone ?? target.phone ?? '').trim();
      const address = String(body.address ?? target.address ?? '').trim();
      const city = String(body.city ?? target.city ?? '').trim();
      const state = String(body.state ?? target.state ?? '').trim();
      const pincode = String(body.pincode ?? target.pincode ?? '').trim();
      const education = String(body.education ?? target.education ?? '').trim();
      const professionalExp = String(body.professionalExperience ?? target.professional_experience ?? '').trim();
      const jobTitles = String(body.jobTitles ?? target.job_titles ?? '').trim();
      const visaStatus = String(body.visaStatus ?? target.visa_status ?? '').trim();
      const locationStr = [city, state].filter(Boolean).join(', ') || target.location || '';

      let ssnEncrypted = target.ssn_encrypted || '';
      let ssnLast4 = target.ssn_last4 || '';
      if (body.clearSsn) {
        ssnEncrypted = '';
        ssnLast4 = '';
      } else if (typeof body.ssn === 'string' && body.ssn.trim()) {
        ssnEncrypted = encryptField(body.ssn.trim());
        ssnLast4 = extractSSNLast4(body.ssn.trim());
      }

      let assignedRecruiterId = target.assigned_recruiter_id || null;
      let assignedAt = target.assigned_at || '';
      if (Object.prototype.hasOwnProperty.call(body, 'assignedRecruiterId')) {
        const nextRecId = body.assignedRecruiterId ? Number(body.assignedRecruiterId) : null;
        if (nextRecId !== assignedRecruiterId) {
          assignedRecruiterId = nextRecId;
          assignedAt = nextRecId ? new Date().toISOString().replace('T', ' ').slice(0, 19) : '';
        }
      }

      await db.prepare(`
        UPDATE users
        SET full_name = ?, email = ?, phone = ?, location = ?,
            address = ?, city = ?, state = ?, pincode = ?,
            education = ?, professional_experience = ?, job_titles = ?, visa_status = ?,
            ssn_encrypted = ?, ssn_last4 = ?, assigned_recruiter_id = ?, assigned_at = ?
        WHERE id = ?
      `).run(
        fullName, email, phone, locationStr,
        address, city, state, pincode,
        education, professionalExp, jobTitles, visaStatus,
        ssnEncrypted, ssnLast4, assignedRecruiterId, assignedAt,
        targetId
      );
      return sendJSON(res, 200, { ok: true });
    }

    if (method === 'DELETE' && adminCandMatch) {
      const targetId = Number(adminCandMatch[1]);
      await db.prepare("DELETE FROM users WHERE id = ? AND role = 'candidate'").run(targetId);
      return sendJSON(res, 200, { ok: true });
    }
  }

  // ---------- RECRUITER GUARD ----------
  if (pathname.startsWith('/api/recruiter/')) {
    const session = await getAuthenticatedSession(req);
    if (!session) return sendJSON(res, 401, { error: 'Not authenticated.' });
    if (session.role !== 'recruiter' && session.role !== 'admin' && session.role !== 'co_admin') return sendJSON(res, 403, { error: 'Recruiter access required.' });

    // ---------- RECRUITER ASSIGNED CANDIDATES (STRICT READ-ONLY) ----------
    if (pathname === '/api/recruiter/assigned-candidates' || pathname.startsWith('/api/recruiter/assigned-candidates/')) {
      if (method !== 'GET') {
        return sendJSON(res, 403, { error: 'Read-only: Only Admin can edit candidate details or assignments.' });
      }
      const isElevated = session.role === 'admin' || session.role === 'co_admin';
      const rows = isElevated
        ? await db.prepare(`
            SELECT u.id, u.full_name, u.email, u.phone, u.address, u.city, u.state, u.pincode,
                   u.education, u.professional_experience, u.job_titles, u.visa_status,
                   u.ssn_last4, u.assigned_at, rec.full_name as assigned_recruiter_name
            FROM users u
            LEFT JOIN users rec ON rec.id = u.assigned_recruiter_id
            WHERE u.role = 'candidate' AND u.assigned_recruiter_id IS NOT NULL
            ORDER BY u.assigned_at DESC, u.id DESC
          `).all()
        : await db.prepare(`
            SELECT u.id, u.full_name, u.email, u.phone, u.address, u.city, u.state, u.pincode,
                   u.education, u.professional_experience, u.job_titles, u.visa_status,
                   u.ssn_last4, u.assigned_at, rec.full_name as assigned_recruiter_name
            FROM users u
            LEFT JOIN users rec ON rec.id = u.assigned_recruiter_id
            WHERE u.role = 'candidate' AND u.assigned_recruiter_id = ?
            ORDER BY u.assigned_at DESC, u.id DESC
          `).all(session.id);

      // NEVER return raw/decrypted SSN to recruiters — masked last 4 only
      const candidates = rows.map((c) => ({
        id: c.id,
        full_name: c.full_name,
        email: c.email,
        phone: c.phone || '',
        address: c.address || '',
        city: c.city || '',
        state: c.state || '',
        pincode: c.pincode || '',
        education: c.education || '',
        professional_experience: c.professional_experience || '',
        job_titles: c.job_titles || '',
        visa_status: c.visa_status || '',
        ssn_masked: maskSSN(c.ssn_last4),
        assigned_at: c.assigned_at || '',
        assigned_recruiter_name: c.assigned_recruiter_name || '',
      }));
      return sendJSON(res, 200, { candidates, readOnly: true });
    }

    // ---------- RECRUITER HRMS (REQUIRES ADMIN-GRANTED hrms_access) ----------
    if (pathname.startsWith('/api/recruiter/hrms/')) {
      const hasHrms = session.role === 'admin' || session.role === 'co_admin' || Boolean(session.hrms_access);
      if (method === 'GET' && pathname === '/api/recruiter/hrms/me') {
        if (!hasHrms) return sendJSON(res, 200, { hrmsAccess: false, activeShift: null, activeBreak: null, shifts: [], breaks: [] });

        // Fetch active shift + history in ONE single batched Turso HTTP round-trip!
        const [activeRes, shiftsRes, openBreakRes] = await db.batch([
          {
            sql: `SELECT s.*, MAX(0, CAST((julianday('now') - julianday(s.login_at)) * 86400 AS INTEGER)) as gross_seconds
                  FROM hrms_shifts s
                  WHERE s.user_id = ? AND s.status IN ('Working', 'On Break')
                  ORDER BY s.id DESC LIMIT 1`,
            args: [session.id],
          },
          {
            sql: `SELECT s.*, (SELECT COUNT(*) FROM hrms_breaks b WHERE b.shift_id = s.id) as break_count
                  FROM hrms_shifts s
                  WHERE s.user_id = ?
                  ORDER BY s.id DESC LIMIT 60`,
            args: [session.id],
          },
          {
            sql: `SELECT b.*, MAX(0, CAST((julianday('now') - julianday(b.break_start_at)) * 86400 AS INTEGER)) as current_seconds
                  FROM hrms_breaks b
                  WHERE b.user_id = ?
                  ORDER BY b.id DESC LIMIT 30`,
            args: [session.id],
          },
        ]);

        const activeShift = activeRes.rows[0] || null;
        const todayBreaks = activeShift ? openBreakRes.rows.filter((b) => b.shift_id === activeShift.id) : [];
        const activeBreak = todayBreaks.find((b) => !b.break_end_at) || null;

        return sendJSON(res, 200, {
          hrmsAccess: true,
          istNow: getCurrentISTString(),
          today: getTodayISTDate(),
          activeShift,
          activeBreak,
          todayBreaks,
          shifts: shiftsRes.rows,
        });
      }

      if (!hasHrms) {
        return sendJSON(res, 403, { error: 'HRMS access has not been granted for your account. Contact an Admin.' });
      }

      if (method === 'POST' && pathname === '/api/recruiter/hrms/login') {
        const existing = await db.prepare("SELECT id FROM hrms_shifts WHERE user_id = ? AND status IN ('Working', 'On Break')").get(session.id);
        if (existing) return sendJSON(res, 409, { error: 'You already have an active shift logged in.' });
        const body = await readJSONBody(req);
        const dept = String(body.department || 'Recruitment').trim();
        const notes = String(body.notes || '').trim();
        const ist = getCurrentISTString();
        const today = getTodayISTDate();
        const [shiftRes] = await db.batch([
          {
            sql: `INSERT INTO hrms_shifts (user_id, employee_name, email, department, work_date, login_ist, status, notes)
                  VALUES (?, ?, ?, ?, ?, ?, 'Working', ?)`,
            args: [session.id, session.full_name, session.email, dept, today, ist, notes],
          },
          {
            sql: `INSERT INTO attendance_logs (employee_name, department, work_date, check_in_ist, status, notes)
                  VALUES (?, ?, ?, ?, 'Present', 'HRMS Shift #' || last_insert_rowid())`,
            args: [session.full_name, dept, today, ist],
          },
        ]);
        return sendJSON(res, 201, { shiftId: shiftRes.lastInsertRowid, loginIst: ist });
      }

      if (method === 'POST' && pathname === '/api/recruiter/hrms/break-start') {
        const shift = await db.prepare("SELECT id FROM hrms_shifts WHERE user_id = ? AND status = 'Working' ORDER BY id DESC LIMIT 1").get(session.id);
        if (!shift) return sendJSON(res, 400, { error: 'No active working shift found. Clock in first or end your current break.' });
        const body = await readJSONBody(req);
        const reason = String(body.reason || 'Short Break').trim();
        const ist = getCurrentISTString();
        await db.batch([
          { sql: 'INSERT INTO hrms_breaks (shift_id, user_id, break_start_ist, reason) VALUES (?, ?, ?, ?)', args: [shift.id, session.id, ist, reason] },
          { sql: "UPDATE hrms_shifts SET status = 'On Break' WHERE id = ?", args: [shift.id] },
        ]);
        return sendJSON(res, 201, { ok: true, breakStartIst: ist });
      }

      if (method === 'POST' && pathname === '/api/recruiter/hrms/break-end') {
        const shift = await db.prepare("SELECT id FROM hrms_shifts WHERE user_id = ? AND status = 'On Break' ORDER BY id DESC LIMIT 1").get(session.id);
        if (!shift) return sendJSON(res, 400, { error: 'You are not currently on a break.' });
        const ist = getCurrentISTString();
        const [, totalRes] = await db.batch([
          {
            sql: `UPDATE hrms_breaks
                  SET break_end_at = datetime('now'),
                      break_end_ist = ?,
                      duration_seconds = MAX(0, CAST((julianday('now') - julianday(break_start_at)) * 86400 AS INTEGER))
                  WHERE shift_id = ? AND (break_end_at = '' OR break_end_at IS NULL)`,
            args: [ist, shift.id],
          },
          { sql: 'SELECT COALESCE(SUM(duration_seconds), 0) as s FROM hrms_breaks WHERE shift_id = ?', args: [shift.id] },
        ]);
        const totalBreak = Number(totalRes.rows[0]?.s || 0);
        await db.prepare("UPDATE hrms_shifts SET status = 'Working', total_break_seconds = ? WHERE id = ?").run(totalBreak, shift.id);
        return sendJSON(res, 200, { ok: true, breakEndIst: ist, totalBreakSeconds: totalBreak });
      }

      if (method === 'POST' && pathname === '/api/recruiter/hrms/logout') {
        const shift = await db.prepare("SELECT id FROM hrms_shifts WHERE user_id = ? AND status IN ('Working', 'On Break') ORDER BY id DESC LIMIT 1").get(session.id);
        if (!shift) return sendJSON(res, 400, { error: 'No active shift to clock out.' });
        const ist = getCurrentISTString();
        // Close open break, compute total break & gross shift seconds in ONE single batched Turso round-trip!
        const [, totalRes, grossRes] = await db.batch([
          {
            sql: `UPDATE hrms_breaks
                  SET break_end_at = datetime('now'),
                      break_end_ist = ?,
                      duration_seconds = MAX(0, CAST((julianday('now') - julianday(break_start_at)) * 86400 AS INTEGER))
                  WHERE shift_id = ? AND (break_end_at = '' OR break_end_at IS NULL)`,
            args: [ist, shift.id],
          },
          { sql: 'SELECT COALESCE(SUM(duration_seconds), 0) as s FROM hrms_breaks WHERE shift_id = ?', args: [shift.id] },
          { sql: "SELECT MAX(0, CAST((julianday('now') - julianday(login_at)) * 86400 AS INTEGER)) as g FROM hrms_shifts WHERE id = ?", args: [shift.id] },
        ]);
        const totalBreak = Number(totalRes.rows[0]?.s || 0);
        const netWork = Math.max(0, Number(grossRes.rows[0]?.g || 0) - totalBreak);
        await db.batch([
          {
            sql: `UPDATE hrms_shifts
                  SET status = 'Logged Out', logout_at = datetime('now'), logout_ist = ?, total_break_seconds = ?, net_work_seconds = ?
                  WHERE id = ?`,
            args: [ist, totalBreak, netWork, shift.id],
          },
          { sql: "UPDATE attendance_logs SET check_out_ist = ?, status = 'Completed' WHERE notes = ?", args: [ist, `HRMS Shift #${shift.id}`] },
        ]);
        return sendJSON(res, 200, { ok: true, logoutIst: ist, totalBreakSeconds: totalBreak, netWorkSeconds: netWork });
      }

      if (method === 'GET' && pathname === '/api/recruiter/hrms/leaves') {
        const leaves = await db.prepare('SELECT * FROM hrms_leaves WHERE user_id = ? ORDER BY id DESC LIMIT 100').all(session.id);
        const pending = leaves.filter((l) => l.status === 'Pending').length;
        const approved = leaves.filter((l) => l.status === 'Approved').length;
        const rejected = leaves.filter((l) => l.status === 'Rejected').length;
        const approvedDays = leaves.filter((l) => l.status === 'Approved').reduce((acc, l) => acc + Number(l.total_days || 0), 0);
        return sendJSON(res, 200, { leaves, summary: { pending, approved, rejected, approvedDays } });
      }

      if (method === 'POST' && pathname === '/api/recruiter/hrms/leaves') {
        const body = await readJSONBody(req);
        const allowedTypes = new Set(['Casual Leave', 'Sick Leave', 'Paid Leave', 'Work From Home', 'Emergency Leave', 'Unpaid Leave']);
        const leaveType = allowedTypes.has(body.leaveType) ? body.leaveType : 'Casual Leave';
        const startDate = String(body.startDate || '').trim();
        const endDate = String(body.endDate || startDate).trim();
        const reason = String(body.reason || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
          return sendJSON(res, 400, { error: 'Valid start and end dates (YYYY-MM-DD) are required.' });
        }
        const sd = new Date(startDate + 'T00:00:00Z');
        const ed = new Date(endDate + 'T00:00:00Z');
        if (isNaN(sd) || isNaN(ed) || ed < sd) {
          return sendJSON(res, 400, { error: 'End date must be on or after the start date.' });
        }
        const totalDays = Math.round((ed - sd) / 86400000) + 1;
        const [ins] = await db.batch([
          {
            sql: `INSERT INTO hrms_leaves (user_id, employee_name, email, leave_type, start_date, end_date, total_days, reason, status)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending')`,
            args: [session.id, session.full_name, session.email, leaveType, startDate, endDate, totalDays, reason],
          },
          {
            sql: `INSERT INTO notifications (recipient_role, type, title, message, related_user_id)
                  VALUES ('admin', 'leave_request', ?, ?, ?)`,
            args: [
              `Leave Request: ${session.full_name}`,
              `${session.full_name} requested ${totalDays} day(s) ${leaveType} (${startDate} to ${endDate}).`,
              session.id,
            ],
          },
        ]);
        return sendJSON(res, 201, { id: ins.lastInsertRowid, totalDays, status: 'Pending' });
      }

      const recLeaveDelMatch = pathname.match(/^\/api\/recruiter\/hrms\/leaves\/(\d+)$/);
      if (method === 'DELETE' && recLeaveDelMatch) {
        const leaveId = Number(recLeaveDelMatch[1]);
        const target = await db.prepare('SELECT id, user_id, status FROM hrms_leaves WHERE id = ?').get(leaveId);
        if (!target || target.user_id !== session.id) return sendJSON(res, 404, { error: 'Leave request not found.' });
        if (target.status !== 'Pending') return sendJSON(res, 400, { error: 'Only Pending leave requests can be cancelled.' });
        await db.prepare('DELETE FROM hrms_leaves WHERE id = ?').run(leaveId);
        return sendJSON(res, 200, { ok: true });
      }

      if (method === 'GET' && pathname === '/api/recruiter/hrms/attendance') {
        const month = normalizeMonthParam(url.searchParams.get('month'));
        const summary = await buildRecruiterAttendanceSummary(session.id, month);
        if (session.role !== 'admin') {
          // Strict RBAC: never expose payables, INR rates, or caps to recruiters / co-admins / candidates
          return sendJSON(res, 200, {
            month: summary.month,
            submissions: {
              total: summary.submissions.total,
              dailyCounts: summary.submissions.dailyCounts,
            },
            attendance: summary.attendance,
          });
        }
        return sendJSON(res, 200, summary);
      }

      if (method === 'GET' && pathname === '/api/recruiter/hrms/attendance/export.csv') {
        const month = normalizeMonthParam(url.searchParams.get('month'));
        const summary = await buildRecruiterAttendanceSummary(session.id, month);
        return sendCSV(res, `ascenso_my_attendance_${month}.csv`, [
          ['Date', 'Status', 'First Login (IST)', 'Last Logout (IST)', 'Shifts', 'Break (sec)', 'Net Work (sec)', 'Submissions'],
          ...summary.attendance.dailyRows.map((d) => [d.date, d.status, d.firstLoginIst, d.lastLogoutIst, d.shiftCount, d.breakSeconds, d.workSeconds, d.submissions]),
          [],
          ['SUMMARY', month, 'Total Submissions', summary.submissions.total, 'Present Days', summary.attendance.presentDays, 'Leave Days', summary.attendance.leaveDays],
        ]);
      }
    }

    if (method === 'GET' && pathname === '/api/recruiter/overview') {
      const isElevated = session.role === 'admin' || session.role === 'co_admin';
      const todayIst = getTodayISTDate();
      const todayEst = getTodayESTDate();
      // Recruiter KPIs reflect ONLY applicants submitted by that recruiter (not received candidate applications)
      const scopeWhere = isElevated
        ? 'WHERE a.added_by_recruiter = 1'
        : 'WHERE a.added_by_recruiter = 1 AND a.added_by_user_id = ?';
      const scopeArgs = isElevated ? [] : [session.id];

      const [todayCandRes, assignedRes, shortRes, intRes, recentRes] = await db.batch([
        {
          // Pull recent submissions (last 48h UTC covers any EST/EDT day accurately across US DST)
          sql: `SELECT a.applied_at FROM applications a ${scopeWhere} AND a.applied_at >= datetime('now', '-48 hours')`,
          args: [...scopeArgs],
        },
        isElevated
          ? { sql: "SELECT COUNT(*) as c FROM users WHERE role = 'candidate' AND assigned_recruiter_id IS NOT NULL", args: [] }
          : { sql: "SELECT COUNT(*) as c FROM users WHERE role = 'candidate' AND assigned_recruiter_id = ?", args: [session.id] },
        {
          sql: `SELECT COUNT(*) as c FROM applications a ${scopeWhere} AND a.status = 'Shortlisted'`,
          args: [...scopeArgs],
        },
        {
          sql: `SELECT COUNT(*) as c FROM applications a ${scopeWhere} AND a.status = 'Interview'`,
          args: [...scopeArgs],
        },
        {
          sql: `SELECT a.id, a.full_name, a.email, a.ats_score, a.status, a.applied_at, a.experience_years,
                       COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as job_title,
                       CASE WHEN a.custom_role != '' OR j.id IS NULL THEN 'CUSTOM' ELSE j.job_code END as job_code
                FROM applications a
                LEFT JOIN jobs j ON j.id = a.job_id
                ${scopeWhere}
                ORDER BY a.id DESC LIMIT 8`,
          args: [...scopeArgs],
        },
      ]);
      const todayAppsEst = todayCandRes.rows.filter((r) => getEstDateKeyFromUtc(r.applied_at) === todayEst).length;
      const assignedCount = Number(assignedRes.rows[0]?.c || 0);
      return sendJSON(res, 200, {
        todayApps: todayAppsEst,
        totalApplicants: assignedCount,
        totalApps: assignedCount,
        shortlisted: Number(shortRes.rows[0]?.c || 0),
        interviews: Number(intRes.rows[0]?.c || 0),
        recent: recentRes.rows,
        todayEst,
        todayIst,
      });
    }

    if (method === 'GET' && pathname === '/api/recruiter/applications') {
      const statusFilter = searchParams.get('status') || '';
      const jobId = searchParams.get('jobId') || '';
      const isElevated = session.role === 'admin' || session.role === 'co_admin';
      // Strictly isolate per recruiter: only assigned candidates' applications or own unassigned submissions
      const querySql = `
        SELECT ${APP_LIST_COLS_SQL}, COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as job_title,
               CASE WHEN a.custom_role != '' OR j.id IS NULL THEN 'CUSTOM' ELSE j.job_code END as job_code,
               COALESCE(j.department, 'Client / Marketing') as department,
               COALESCE(j.location, a.current_location, '') as job_location,
               COALESCE(j.description, '') as job_description,
               COALESCE(j.responsibilities, '') as job_responsibilities,
               COALESCE(j.experience_label, '') as experience_label,
               CASE WHEN a.user_id IS NOT NULL OR EXISTS(SELECT 1 FROM users u WHERE lower(u.email) = lower(a.email)) THEN 1 ELSE 0 END as candidate_registered
        FROM applications a
        LEFT JOIN jobs j ON j.id = a.job_id
        WHERE a.added_by_recruiter = 1 ${isElevated ? '' : `AND ${RECRUITER_APP_SCOPE_SQL}`}
        ORDER BY a.id DESC
      `;
      let rows = isElevated
        ? await db.prepare(querySql).all()
        : await db.prepare(querySql).all(session.id, session.id, session.id);
      if (statusFilter && statusFilter !== 'All') rows = rows.filter((r) => r.status === statusFilter);
      if (jobId && jobId !== 'All') rows = rows.filter((r) => String(r.job_id) === jobId);
      return sendJSON(res, 200, { applications: rows });
    }

    if (method === 'POST' && pathname === '/api/recruiter/applications') {
      const body = await readJSONBody(req);
      const roleInput = String(body.roleTitle || body.customRole || '').trim();
      let job = null;
      if (body.jobId) {
        job = await db.prepare('SELECT * FROM jobs WHERE id = ?').get(Number(body.jobId));
      }
      if (!job && roleInput) {
        job = await db.prepare('SELECT * FROM jobs WHERE lower(title) = ?').get(roleInput.toLowerCase());
      }
      const isCustomRole = Boolean(roleInput && (!job || job.title.toLowerCase() !== roleInput.toLowerCase()));
      const companyName = String(body.companyName || '').trim();
      const fullName = String(body.fullName || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const phone = String(body.phone || '').trim();
      const location = String(body.location || job?.location || '').trim();
      const experienceYears = Number(body.experienceYears) || 0;
      const noticePeriod = String(body.noticePeriod || '30 Days').trim();
      const expectedCtc = String(body.expectedCtc || '').trim();
      const workMode = String(body.workMode || 'Hybrid').trim();
      const linkedinUrl = String(body.linkedinUrl || '').trim();
      const customJd = String(body.customJd || '').trim();
      const customRole = isCustomRole ? roleInput : '';
      const allowedStatuses = new Set(['Applied', 'Shortlisted', 'Interview', 'Offered', 'Rejected']);
      const status = (session.role === 'admin' || session.role === 'co_admin') && allowedStatuses.has(body.status)
        ? body.status
        : 'Applied';
      const resumeTextInput = String(body.resumeText || '').trim();

      if (!companyName || !fullName || !email || !email.includes('@') || (!roleInput && !job)) {
        return sendJSON(res, 400, { error: 'Company name, candidate name, role, and valid email are required.' });
      }

      let uploaded = { originalName: '', storedName: '' };
      let extractedResumeText = resumeTextInput;
      let parseMethod = resumeTextInput ? 'manual' : 'none';
      if (body.resumeBase64 && body.resumeFileName) {
        uploaded = saveUploadedResume(body.resumeFileName, body.resumeBase64);
        const savedPath = path.join(UPLOAD_DIR, uploaded.storedName);
        const parsed = extractTextFromFile(savedPath, uploaded.originalName);
        if (parsed.text) {
          extractedResumeText = parsed.text;
          parseMethod = parsed.method;
        } else {
          parseMethod = parsed.method;
        }
      }

      const jdForAts = customJd || (job ? job.description : roleInput);
      const atsInput = extractedResumeText || `${fullName} ${companyName} ${roleInput} ${location} ${experienceYears} years experience`;
      const atsResult = analyzeResume(atsInput, jdForAts, experienceYears);

      const existingUser = await db.prepare('SELECT id, full_name, email, phone, assigned_recruiter_id, approval_status FROM users WHERE lower(email) = ?').get(email);
      if (
        session.role === 'recruiter' &&
        existingUser &&
        existingUser.assigned_recruiter_id &&
        Number(existingUser.assigned_recruiter_id) !== Number(session.id)
      ) {
        return sendJSON(res, 403, { error: 'This candidate is assigned to another recruiter.' });
      }
      // Lock Name, Email & Phone server-side for existing Admin-assigned candidates
      let effectiveName = fullName;
      let effectiveEmail = email;
      let effectivePhone = phone || '';
      if (session.role === 'recruiter' && existingUser && existingUser.assigned_recruiter_id && Number(existingUser.assigned_recruiter_id) === Number(session.id)) {
        effectiveName = existingUser.full_name;
        effectiveEmail = existingUser.email.toLowerCase();
        effectivePhone = existingUser.phone || phone || '';
      }

      let linkedUserId = existingUser?.id || null;
      let accountCreated = false;
      let requiresAdminApproval = false;
      let tempPassword = '';

      // Automatically create Candidate Portal account if not yet in database
      // When a RECRUITER adds a brand-new candidate, mark it Pending until Admin accepts & assigns!
      if (!linkedUserId) {
        const isRecruiterAdd = session.role === 'recruiter';
        const initApproval = isRecruiterAdd ? 'Pending' : 'Approved';
        tempPassword = `Ascenso@${randomToken(3).toUpperCase()}`;
        const candAddress = String(body.address || '').trim();
        const candCity = String(body.city || '').trim();
        const candState = String(body.state || '').trim();
        const candPincode = String(body.pincode || '').trim();
        const candEducation = String(body.education || '').trim();
        const candProExp = String(body.professionalExperience || '').trim();
        const candJobTitles = String(body.jobTitles || '').trim();
        const candSsnRaw = String(body.ssn || '').trim();
        const candSsnEnc = (candSsnRaw && !candSsnRaw.startsWith('***')) ? encryptField(candSsnRaw) : '';
        const candSsnLast4 = (candSsnRaw && !candSsnRaw.startsWith('***')) ? extractSSNLast4(candSsnRaw) : '';
        const derivedLoc = location || [candCity, candState].filter(Boolean).join(', ');

        const newUser = await db.prepare(`
          INSERT INTO users (
            full_name, email, password_hash, role, approval_status, title, phone, location,
            address, city, state, pincode, education, professional_experience, job_titles,
            ssn_encrypted, ssn_last4, experience_years, linkedin_url
          )
          VALUES (?, ?, ?, 'candidate', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          effectiveName,
          effectiveEmail,
          hashPassword(tempPassword),
          initApproval,
          roleInput || job?.title || 'Candidate',
          effectivePhone,
          derivedLoc,
          candAddress, candCity, candState, candPincode, candEducation, candProExp, candJobTitles,
          candSsnEnc, candSsnLast4,
          experienceYears,
          linkedinUrl
        );
        linkedUserId = newUser.lastInsertRowid;
        accountCreated = true;
        requiresAdminApproval = isRecruiterAdd;
        if (isRecruiterAdd) {
          await db.prepare(`
            INSERT INTO notifications (recipient_role, type, title, message, related_user_id)
            VALUES ('admin', 'candidate_request', ?, ?, ?)
          `).run(
            `New Candidate Request: ${effectiveName}`,
            `${session.full_name} added a new candidate (${effectiveName}, ${effectiveEmail}). Approve in Approvals to activate & assign.`,
            linkedUserId
          );
        }
        console.log(`[AUTO CANDIDATE ACCOUNT] Created ${effectiveEmail} (${initApproval}) via recruiter add.`);
      }

      // Forward resume directly to careers.ascensoai@gmail.com; do NOT store binary blob in Turso once delivered!
      let emailedResult = { sent: false, to: getNotifyEmail() };
      if (body.resumeBase64 && body.resumeFileName) {
        emailedResult = await sendResumeEmail({
          companyName,
          fullName: effectiveName,
          email: effectiveEmail,
          phone: effectivePhone,
          roleTitle: customRole || job?.title || roleInput,
          location,
          experienceYears,
          atsScore: atsResult.totalScore,
          submittedBy: `${session.full_name} (${session.email})`,
          jd: jdForAts,
          resumeFileName: uploaded.originalName || body.resumeFileName,
          resumeBase64: body.resumeBase64,
        });
      }
      const resumeDataBase64 = (body.resumeBase64 && !emailedResult.sent)
        ? String(body.resumeBase64).slice(0, 4 * 1024 * 1024)
        : '';

      const result = await db.prepare(`
        INSERT INTO applications (
          job_id, user_id, full_name, email, phone, experience_years,
          current_company, current_location, notice_period, expected_ctc, work_mode,
          linkedin_url, cover_note, resume_original_name, resume_stored_name, resume_text, resume_data_base64, resume_drive_url,
          ats_score, ats_breakdown_json, status, added_by_recruiter, added_by_user_id, custom_role, custom_jd
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      `).run(
        job ? job.id : null, linkedUserId, effectiveName, effectiveEmail, effectivePhone || '—', experienceYears,
        companyName, location, noticePeriod, expectedCtc, workMode,
        linkedinUrl, '', uploaded.originalName, uploaded.storedName, extractedResumeText, resumeDataBase64, emailedResult.driveUrl || '',
        atsResult.totalScore,
        JSON.stringify({
          keywords: atsResult.breakdown.keywords.score,
          sections: atsResult.breakdown.sections.score,
          experience: atsResult.breakdown.experience.score,
          readability: atsResult.breakdown.readability.score,
        }),
        status,
        session.id,
        customRole,
        customJd
      );

      return sendJSON(res, 201, {
        id: result.lastInsertRowid,
        roleTitle: customRole || job?.title || roleInput,
        atsScore: atsResult.totalScore,
        emailedTo: emailedResult.sent ? emailedResult.to : null,
        driveUrl: emailedResult.driveUrl || null,
        storedInDb: Boolean(resumeDataBase64),
        parseMethod,
        linkedToAccount: true,
        accountCreated,
        requiresAdminApproval,
        tempPassword: (accountCreated && !requiresAdminApproval) ? tempPassword : null,
        candidateEmail: effectiveEmail,
      });
    }

    const delAppMatch = pathname.match(/^\/api\/recruiter\/applications\/(\d+)$/);
    if (method === 'DELETE' && delAppMatch) {
      const appId = Number(delAppMatch[1]);
      if (!await canRecruiterAccessApp(session, appId)) {
        return sendJSON(res, 403, { error: 'You can only delete applications for your own or assigned candidates.' });
      }
      await db.prepare('DELETE FROM applications WHERE id = ?').run(appId);
      return sendJSON(res, 200, { ok: true });
    }

    const statusMatch = pathname.match(/^\/api\/recruiter\/applications\/(\d+)\/status$/);
    if (method === 'PATCH' && statusMatch) {
      if (session.role !== 'admin' && session.role !== 'co_admin') {
        return sendJSON(res, 403, { error: 'Only Admin can change application status.' });
      }
      const appId = Number(statusMatch[1]);
      const body = await readJSONBody(req);
      const allowed = new Set(['Applied', 'Shortlisted', 'Interview', 'Offered', 'Rejected']);
      if (!allowed.has(body.status)) return sendJSON(res, 400, { error: 'Invalid status value.' });
      await db.prepare("UPDATE applications SET status = ?, updated_at = datetime('now') WHERE id = ?").run(
        body.status,
        appId
      );
      return sendJSON(res, 200, { ok: true, status: body.status });
    }

    if (method === 'POST' && pathname === '/api/recruiter/interviews') {
      const body = await readJSONBody(req);
      const appId = Number(body.applicationId);
      if (appId && !await canRecruiterAccessApp(session, appId)) {
        return sendJSON(res, 403, { error: 'You can only schedule interviews for your own or assigned candidates.' });
      }
      const scheduled = String(body.scheduledForIst || '').trim();
      const roundName = String(body.roundName || 'Technical Round').trim();
      const mode = String(body.meetingMode || 'Google Meet').trim();
      const link = String(body.meetingLink || '').trim();
      const interviewer = String(body.interviewer || session.full_name).trim();
      const notes = String(body.notes || '').trim();
      if (!appId || !scheduled) {
        return sendJSON(res, 400, { error: 'Application and IST date/time are required.' });
      }
      await db.prepare(`
        INSERT INTO interviews (application_id, scheduled_for_ist, round_name, meeting_mode, meeting_link, interviewer, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(appId, scheduled, roundName, mode, link, interviewer, notes);
      await db.prepare("UPDATE applications SET status = 'Interview', updated_at = datetime('now') WHERE id = ?").run(appId);
      const appInfo = await db.prepare(`
        SELECT a.full_name, a.email, a.current_company, COALESCE(NULLIF(a.custom_role, ''), j.title, 'Open Role') as job_title
        FROM applications a
        LEFT JOIN jobs j ON j.id = a.job_id
        WHERE a.id = ?
      `).get(appId);
      const host = String(req.headers.host || 'ascenso-ai-hrms.vercel.app');
      const proto = host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https';
      const siteOrigin = `${proto}://${host}`;
      let emailResult = { sent: false, to: appInfo?.email || '' };
      if (appInfo && appInfo.email) {
        emailResult = await sendInterviewInviteEmail({
          toEmail: appInfo.email,
          candidateName: appInfo.full_name,
          jobRole: appInfo.job_title,
          companyName: appInfo.current_company || '',
          roundName,
          scheduledFor: scheduled,
          mode,
          interviewer,
          meetingLink: link || (mode === 'Interview Studio' ? `${siteOrigin}/ai-interview.html` : ''),
          loginUrl: `${siteOrigin}/candidate-login.html`,
          notes,
          isAiStudio: mode === 'Interview Studio',
        });
      }
      return sendJSON(res, 201, {
        ok: true,
        emailSent: Boolean(emailResult.sent),
        emailTo: emailResult.to || '',
        emailReason: emailResult.reason || '',
      });
    }

    // Job management is strictly Admin-only
    if (pathname === '/api/recruiter/jobs' || pathname.startsWith('/api/recruiter/jobs/')) {
      return sendJSON(res, 403, { error: 'Only Admin can add, update, or delete job postings.' });
    }

    if (method === 'GET' && pathname === '/api/recruiter/attendance') {
      const isElevated = session.role === 'admin' || session.role === 'co_admin';
      const logs = isElevated
        ? await db.prepare('SELECT * FROM attendance_logs ORDER BY id DESC').all()
        : await db.prepare(`
            SELECT * FROM attendance_logs
            WHERE lower(employee_name) = lower(?)
               OR notes IN (SELECT 'HRMS Shift #' || id FROM hrms_shifts WHERE user_id = ?)
            ORDER BY id DESC
          `).all(session.full_name, session.id);
      return sendJSON(res, 200, { logs, istNow: getCurrentISTString(), today: getTodayISTDate() });
    }

    if (method === 'POST' && pathname === '/api/recruiter/attendance') {
      const body = await readJSONBody(req);
      const emp = String(body.employeeName || session.full_name).trim();
      const dept = String(body.department || 'Talent Acquisition').trim();
      const status = String(body.status || 'Present').trim();
      const notes = String(body.notes || '').trim();
      const r = await db.prepare(`
        INSERT INTO attendance_logs (employee_name, department, work_date, check_in_ist, status, notes)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(emp, dept, getTodayISTDate(), getCurrentISTString(), status, notes);
      const log = await db.prepare('SELECT * FROM attendance_logs WHERE id = ?').get(r.lastInsertRowid);
      return sendJSON(res, 201, { log });
    }

    const checkoutMatch = pathname.match(/^\/api\/recruiter\/attendance\/(\d+)\/checkout$/);
    if (method === 'PATCH' && checkoutMatch) {
      await db.prepare("UPDATE attendance_logs SET check_out_ist = ?, status = 'Completed' WHERE id = ?").run(
        getCurrentISTString(),
        Number(checkoutMatch[1])
      );
      return sendJSON(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/recruiter/export/applications.csv') {
      const isElevated = session.role === 'admin' || session.role === 'co_admin';
      const recParam = searchParams.get('recruiterId');
      const recFilterId = isElevated && recParam && /^\d+$/.test(recParam) ? Number(recParam) : null;
      const sql = `
        SELECT a.id, a.current_company, a.full_name,
               COALESCE(NULLIF(a.custom_role, ''), j.title, 'Custom Role') as title,
               COALESCE(rec.full_name, 'Recruiter') as recruiter_name,
               a.ats_score, a.current_location,
               COALESCE(NULLIF(a.custom_jd, ''), j.description, '') as jd, a.status,
               a.email, a.phone, a.experience_years, a.notice_period, a.expected_ctc, a.applied_at
        FROM applications a
        LEFT JOIN jobs j ON j.id = a.job_id
        LEFT JOIN users rec ON rec.id = a.added_by_user_id
        WHERE a.added_by_recruiter = 1 ${isElevated ? (recFilterId ? 'AND a.added_by_user_id = ?' : '') : `AND ${RECRUITER_APP_SCOPE_SQL}`}
        ORDER BY a.applied_at DESC, a.id DESC
      `;
      const rows = isElevated
        ? (recFilterId ? await db.prepare(sql).all(recFilterId) : await db.prepare(sql).all())
        : await db.prepare(sql).all(session.id, session.id, session.id);
      const fname = recFilterId ? `ascenso_recruiter_${recFilterId}_submissions_est.csv` : 'ascenso_recruiter_candidates_est.csv';
      return sendCSV(res, fname, [
        ['ID', 'Submitted Date (EST)', 'Submitted Time (EST)', 'Submitted By (Recruiter)', 'Candidate Name', 'Company Name', 'Role', 'ATS Score', 'Location', 'JD', 'Status', 'Email', 'Phone', 'Exp (Yrs)', 'Notice Period', 'Expected CTC', 'Added At (UTC)'],
        ...rows.map((r) => {
          const est = formatEstPartsFromUtc(r.applied_at);
          return [
            r.id, est.est_date, est.est_time, r.recruiter_name, r.full_name, r.current_company, r.title, r.ats_score, r.current_location,
            r.jd, r.status, r.email, r.phone, r.experience_years, r.notice_period, r.expected_ctc, r.applied_at,
          ];
        }),
      ]);
    }

    if (method === 'GET' && pathname === '/api/recruiter/export/attendance.csv') {
      const isElevated = session.role === 'admin' || session.role === 'co_admin';
      const rows = isElevated
        ? await db.prepare('SELECT * FROM attendance_logs ORDER BY id DESC').all()
        : await db.prepare(`
            SELECT * FROM attendance_logs
            WHERE lower(employee_name) = lower(?)
               OR notes IN (SELECT 'HRMS Shift #' || id FROM hrms_shifts WHERE user_id = ?)
            ORDER BY id DESC
          `).all(session.full_name, session.id);
      return sendCSV(res, 'ascenso_attendance_ist.csv', [
        ['ID', 'Employee', 'Department', 'Date', 'Check In (IST)', 'Check Out (IST)', 'Status', 'Notes'],
        ...rows.map((r) => [r.id, r.employee_name, r.department, r.work_date, r.check_in_ist, r.check_out_ist, r.status, r.notes]),
      ]);
    }
  }

  // ---------- ROBOTIC AI MOCK INTERVIEW (AUTH OR SIGNED ZERO-LOGIN INVITE LINK) ----------
  if (pathname.startsWith('/api/mock-interview')) {
    const session = await getAuthenticatedSession(req);
    const urlToken = String(url.searchParams.get('t') || '').trim();

    if (method === 'GET' && pathname === '/api/mock-interview/config') {
      return sendJSON(res, 200, {
        liveEnabled: isGeminiConfigured(),
        avatarEnabled: isSimliConfigured(),
        personas: Object.entries(VOICE_PERSONAS).map(([id, v]) => ({ id, label: v.label, gender: v.gender })),
      });
    }

    if (method === 'POST' && pathname === '/api/mock-interview/avatar/session') {
      if (!isSimliConfigured()) {
        return sendJSON(res, 503, { error: 'SIMLI_API_KEY is not configured on this server yet.' });
      }
      const body = await readJSONBody(req);
      const mockInterviewId = body.mockInterviewId ? Number(body.mockInterviewId) : null;
      const inviteToken = String(body.inviteToken || urlToken || '').trim();
      let voicePersona = VOICE_PERSONAS[body.voicePersona] ? body.voicePersona : 'Aoede';

      if (mockInterviewId) {
        const row = await db.prepare('SELECT id, candidate_email, voice_persona FROM mock_interviews WHERE id = ?').get(mockInterviewId);
        if (!row) return sendJSON(res, 404, { error: 'Assigned AI interview not found.' });
        const hasValidInvite = verifyInterviewToken(row.id, row.candidate_email, inviteToken);
        if (!session && !hasValidInvite) {
          return sendJSON(res, 401, { error: 'This interview link is invalid or expired.' });
        }
        if (row.voice_persona && VOICE_PERSONAS[row.voice_persona]) voicePersona = row.voice_persona;
      } else if (!session) {
        return sendJSON(res, 401, { error: 'Please sign in or open your assigned interview link.' });
      }

      try {
        const avatarSession = await createSimliP2PSession({ voicePersona });
        return sendJSON(res, 200, avatarSession);
      } catch (err) {
        console.error('[SIMLI AVATAR ERROR]', err.message);
        return sendJSON(res, 502, { error: err.message });
      }
    }

    if (method === 'POST' && pathname === '/api/mock-interview/assign') {
      if (!session) return sendJSON(res, 401, { error: 'Please sign in to assign AI interviews.' });
      if (session.role !== 'admin' && session.role !== 'co_admin') {
        return sendJSON(res, 403, { error: 'Only Admins can assign AI interviews to candidates.' });
      }
      const body = await readJSONBody(req);
      let candidateUserId = body.candidateUserId ? Number(body.candidateUserId) : null;
      let candidateName = String(body.candidateName || '').trim();
      let candidateEmail = String(body.candidateEmail || '').trim().toLowerCase();
      let applicationId = body.applicationId ? Number(body.applicationId) : null;
      let jobRole = String(body.jobRole || body.role || '').trim();
      let companyName = String(body.companyName || body.company || '').trim();
      let experienceYears = Number(body.experienceYears || 0);
      let jdText = String(body.jdText || '').trim();
      const roundType = String(body.roundType || 'Technical Screening').trim();
      const voicePersona = VOICE_PERSONAS[body.voicePersona] ? body.voicePersona : 'Aoede';
      const dueDate = String(body.dueDate || '').trim();

      if (candidateUserId && (!candidateName || !candidateEmail)) {
        const cand = await db.prepare('SELECT id, full_name, email, experience_years, job_titles, professional_experience FROM users WHERE id = ?').get(candidateUserId);
        if (cand) {
          candidateName = candidateName || cand.full_name;
          candidateEmail = candidateEmail || String(cand.email || '').toLowerCase();
          experienceYears = experienceYears || Number(cand.experience_years || 0);
          if (!jobRole && cand.job_titles) jobRole = String(cand.job_titles).split(',')[0].trim();
        }
      }
      if (applicationId) {
        const app = await db.prepare(`
          SELECT ${APP_LIST_COLS_SQL}, COALESCE(NULLIF(a.custom_role, ''), j.title, '') as role_title,
                 COALESCE(NULLIF(a.custom_jd, ''), j.description, '') as effective_jd
          FROM applications a LEFT JOIN jobs j ON j.id = a.job_id WHERE a.id = ?
        `).get(applicationId);
        if (app) {
          candidateUserId = candidateUserId || app.user_id || null;
          candidateName = candidateName || app.full_name;
          candidateEmail = candidateEmail || String(app.email || '').toLowerCase();
          jobRole = jobRole || app.role_title;
          companyName = companyName || app.current_company || '';
          experienceYears = experienceYears || Number(app.experience_years || 0);
          jdText = jdText || app.effective_jd || '';
        }
      }
      if (!candidateName || !jobRole) {
        return sendJSON(res, 400, { error: 'Candidate and Target Role are required to assign an AI interview.' });
      }
      if (!candidateUserId && candidateEmail) {
        const matchedUser = await db.prepare('SELECT id FROM users WHERE lower(email) = ? LIMIT 1').get(candidateEmail);
        if (matchedUser) candidateUserId = matchedUser.id;
      }

      const [ins] = await db.batch([
        {
          sql: `INSERT INTO mock_interviews (
            conducted_by_user_id, conducted_by_role, candidate_user_id, candidate_name, candidate_email,
            application_id, job_role, company_name, experience_years, jd_text,
            status, assigned_by_user_id, assigned_by_name, round_type, voice_persona, due_date, ai_engine, verdict
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Assigned', ?, ?, ?, ?, ?, 'Ascenso AI', 'Pending')`,
          args: [
            session.id, session.role, candidateUserId, candidateName, candidateEmail,
            applicationId, jobRole, companyName, experienceYears, jdText,
            session.id, session.full_name, roundType, voicePersona, dueDate,
          ],
        },
        {
          sql: `INSERT INTO notifications (recipient_role, type, title, message, related_user_id)
                VALUES ('candidate', 'ai_interview', ?, ?, ?)`,
          args: [
            `AI Interview Assigned: ${jobRole}`,
            `${session.full_name} assigned a live ${roundType} AI interview for ${jobRole}${companyName ? ` (${companyName})` : ''}${dueDate ? ` — due ${dueDate}` : ''}.`,
            candidateUserId,
          ],
        },
      ]);

      const host = String(req.headers.host || 'ascenso-ai-hrms.vercel.app');
      const proto = host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https';
      const siteOrigin = `${proto}://${host}`;
      const inviteToken = signInterviewToken(ins.lastInsertRowid, candidateEmail);
      const studioLink = `${siteOrigin}/ai-interview.html?id=${ins.lastInsertRowid}&t=${inviteToken}`;
      let emailResult = { sent: false, to: candidateEmail || '' };
      if (candidateEmail) {
        emailResult = await sendInterviewInviteEmail({
          toEmail: candidateEmail,
          candidateName,
          jobRole,
          companyName,
          roundName: roundType,
          scheduledFor: dueDate || 'Complete at your convenience',
          mode: 'Interview Studio (Live AI)',
          interviewer: session.full_name,
          meetingLink: studioLink,
          loginUrl: `${siteOrigin}/candidate-login.html`,
          notes: '',
          isAiStudio: true,
        });
      }

      return sendJSON(res, 201, {
        id: ins.lastInsertRowid,
        inviteToken,
        studioLink,
        status: 'Assigned',
        candidateName,
        candidateEmail,
        jobRole,
        companyName,
        roundType,
        voicePersona,
        dueDate,
        emailSent: Boolean(emailResult.sent),
        emailTo: emailResult.to || '',
        emailReason: emailResult.reason || '',
      });
    }

    if (method === 'POST' && pathname === '/api/mock-interview/live/token') {
      if (!isGeminiConfigured()) {
        return sendJSON(res, 503, { error: 'GEMINI_API_KEY is not configured on this server yet.' });
      }
      const body = await readJSONBody(req);
      const inviteToken = String(body.inviteToken || urlToken || '').trim();
      let ctx = {
        mockInterviewId: body.mockInterviewId ? Number(body.mockInterviewId) : null,
        candidateName: String(body.candidateName || session?.full_name || 'Candidate').trim(),
        candidateEmail: String(body.candidateEmail || (session?.role === 'candidate' ? session.email : '')).trim().toLowerCase(),
        candidateUserId: body.candidateUserId ? Number(body.candidateUserId) : (session?.role === 'candidate' ? session.id : null),
        applicationId: body.applicationId ? Number(body.applicationId) : null,
        jobRole: String(body.role || body.jobRole || '').trim(),
        companyName: String(body.company || body.companyName || '').trim(),
        experienceYears: Number(body.experienceYears || 0),
        jdText: String(body.jdText || '').trim(),
        roundType: String(body.roundType || 'Technical Screening').trim(),
        voicePersona: VOICE_PERSONAS[body.voicePersona] ? body.voicePersona : 'Aoede',
      };

      if (ctx.mockInterviewId) {
        const row = await db.prepare('SELECT * FROM mock_interviews WHERE id = ?').get(ctx.mockInterviewId);
        if (!row) return sendJSON(res, 404, { error: 'Assigned AI interview not found.' });
        const hasValidInvite = verifyInterviewToken(row.id, row.candidate_email, inviteToken);
        if (!session && !hasValidInvite) {
          return sendJSON(res, 401, { error: 'This interview link is invalid or expired. Please request a new link.' });
        }
        if (session && !hasValidInvite) {
          const isAdmin = session.role === 'admin' || session.role === 'co_admin';
          const isOwner = row.conducted_by_user_id === session.id;
          const isCand = row.candidate_user_id === session.id || (row.candidate_email && row.candidate_email.toLowerCase() === session.email.toLowerCase());
          if (!isAdmin && !isOwner && !isCand && session.role !== 'recruiter') {
            return sendJSON(res, 403, { error: 'Access denied for this interview.' });
          }
        }
        ctx = {
          ...ctx,
          candidateName: row.candidate_name,
          candidateEmail: row.candidate_email,
          candidateUserId: row.candidate_user_id,
          applicationId: row.application_id,
          jobRole: row.job_role,
          companyName: row.company_name,
          experienceYears: Number(row.experience_years || 0),
          jdText: row.jd_text || '',
          roundType: row.round_type || 'Technical Screening',
          voicePersona: row.voice_persona || ctx.voicePersona,
        };
      } else if (!session) {
        return sendJSON(res, 401, { error: 'Please sign in or open your assigned interview link.' });
      } else if (ctx.applicationId) {
        const app = await db.prepare(`
          SELECT ${APP_LIST_COLS_SQL}, COALESCE(NULLIF(a.custom_role, ''), j.title, '') as role_title,
                 COALESCE(NULLIF(a.custom_jd, ''), j.description, '') as effective_jd
          FROM applications a LEFT JOIN jobs j ON j.id = a.job_id WHERE a.id = ?
        `).get(ctx.applicationId);
        if (app) {
          ctx.candidateName = ctx.candidateName || app.full_name;
          ctx.candidateEmail = ctx.candidateEmail || String(app.email || '').toLowerCase();
          ctx.candidateUserId = ctx.candidateUserId || app.user_id || null;
          ctx.jobRole = ctx.jobRole || app.role_title;
          ctx.companyName = ctx.companyName || app.current_company || '';
          ctx.experienceYears = ctx.experienceYears || Number(app.experience_years || 0);
          ctx.jdText = ctx.jdText || app.effective_jd || '';
        }
      }

      if (!ctx.jobRole) {
        return sendJSON(res, 400, { error: 'Target Role is required to start a Live AI Interview.' });
      }

      const live = await createEphemeralLiveToken(ctx);
      return sendJSON(res, 200, { ...live, context: ctx });
    }

    if (method === 'POST' && pathname === '/api/mock-interview/live/complete') {
      const body = await readJSONBody(req);
      const mockInterviewId = body.mockInterviewId ? Number(body.mockInterviewId) : null;
      const inviteToken = String(body.inviteToken || urlToken || '').trim();
      const transcript = Array.isArray(body.transcript) ? body.transcript : [];
      const durationSeconds = Math.max(0, Math.round(Number(body.durationSeconds || 0)));

      let candidateName = String(body.candidateName || session?.full_name || 'Candidate').trim();
      let candidateEmail = String(body.candidateEmail || (session?.role === 'candidate' ? session.email : '')).trim().toLowerCase();
      let candidateUserId = body.candidateUserId ? Number(body.candidateUserId) : (session?.role === 'candidate' ? session.id : null);
      let applicationId = body.applicationId ? Number(body.applicationId) : null;
      let jobRole = String(body.jobRole || '').trim();
      let companyName = String(body.companyName || '').trim();
      let experienceYears = Number(body.experienceYears || 0);
      let jdText = String(body.jdText || '').trim();
      let roundType = String(body.roundType || 'Technical Screening').trim();
      let voicePersona = VOICE_PERSONAS[body.voicePersona] ? body.voicePersona : 'Aoede';

      let existingRow = null;
      if (mockInterviewId) {
        existingRow = await db.prepare('SELECT * FROM mock_interviews WHERE id = ?').get(mockInterviewId);
        if (!existingRow && !session) return sendJSON(res, 401, { error: 'Invalid interview link.' });
        if (existingRow) {
          const hasValidInvite = verifyInterviewToken(existingRow.id, existingRow.candidate_email, inviteToken);
          if (!session && !hasValidInvite) {
            return sendJSON(res, 401, { error: 'This interview link is invalid or expired.' });
          }
          candidateName = existingRow.candidate_name;
          candidateEmail = existingRow.candidate_email;
          candidateUserId = existingRow.candidate_user_id;
          applicationId = existingRow.application_id;
          jobRole = existingRow.job_role;
          companyName = existingRow.company_name;
          experienceYears = Number(existingRow.experience_years || 0);
          jdText = existingRow.jd_text || jdText;
          roundType = existingRow.round_type || roundType;
          voicePersona = existingRow.voice_persona || voicePersona;
        }
      } else if (!session) {
        return sendJSON(res, 401, { error: 'Please sign in or open your assigned interview link.' });
      }

      if (!jobRole) {
        return sendJSON(res, 400, { error: 'Job role is required to evaluate a live AI interview.' });
      }

      const evaluation = await evaluateLiveTranscript({
        candidateName,
        jobRole,
        companyName,
        jdText,
        roundType,
        transcript,
      });

      const completedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
      let savedId = mockInterviewId;

      if (existingRow) {
        await db.batch([
          {
            sql: `UPDATE mock_interviews
                  SET status = 'Completed',
                      overall_score = ?,
                      technical_score = ?,
                      communication_score = ?,
                      clarity_score = ?,
                      verdict = ?,
                      summary_feedback = ?,
                      duration_seconds = ?,
                      ai_engine = ?,
                      transcript_json = ?,
                      answers_json = ?,
                      strengths_json = ?,
                      red_flags_json = ?,
                      completed_at = ?
                  WHERE id = ?`,
            args: [
              evaluation.overallScore,
              evaluation.technicalScore,
              evaluation.communicationScore,
              evaluation.clarityScore,
              evaluation.verdict,
              evaluation.summaryFeedback,
              durationSeconds,
              evaluation.aiEngine,
              JSON.stringify(transcript),
              JSON.stringify(evaluation.details || []),
              JSON.stringify(evaluation.strengths || []),
              JSON.stringify(evaluation.redFlags || []),
              completedAt,
              mockInterviewId,
            ],
          },
          {
            sql: `INSERT INTO notifications (recipient_role, type, title, message, related_user_id)
                  VALUES ('admin', 'ai_interview_done', ?, ?, ?)`,
            args: [
              `AI Interview Completed: ${candidateName}`,
              `${candidateName} finished ${jobRole} (${roundType}) — Score: ${evaluation.overallScore}% (${evaluation.verdict}).`,
              candidateUserId,
            ],
          },
        ]);
      } else {
        const [ins] = await db.batch([
          {
            sql: `INSERT INTO mock_interviews (
              conducted_by_user_id, conducted_by_role, candidate_user_id, candidate_name, candidate_email,
              application_id, job_role, company_name, experience_years, jd_text,
              questions_json, answers_json, overall_score, technical_score, communication_score,
              clarity_score, verdict, summary_feedback, duration_seconds,
              status, round_type, voice_persona, ai_engine, transcript_json, strengths_json, red_flags_json, completed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, 'Completed', ?, ?, ?, ?, ?, ?, ?)`,
            args: [
              session.id, session.role, candidateUserId, candidateName, candidateEmail,
              applicationId, jobRole, companyName, experienceYears, jdText,
              JSON.stringify(evaluation.details || []),
              evaluation.overallScore,
              evaluation.technicalScore,
              evaluation.communicationScore,
              evaluation.clarityScore,
              evaluation.verdict,
              evaluation.summaryFeedback,
              durationSeconds,
              roundType,
              voicePersona,
              evaluation.aiEngine,
              JSON.stringify(transcript),
              JSON.stringify(evaluation.strengths || []),
              JSON.stringify(evaluation.redFlags || []),
              completedAt,
            ],
          },
        ]);
        savedId = ins.lastInsertRowid;
      }

      return sendJSON(res, 200, {
        id: savedId,
        status: 'Completed',
        candidateName,
        jobRole,
        companyName,
        roundType,
        durationSeconds,
        transcript,
        ...evaluation,
      });
    }

    if (method === 'POST' && pathname === '/api/mock-interview/start') {
      const body = await readJSONBody(req);
      const mockInterviewId = body.mockInterviewId ? Number(body.mockInterviewId) : null;
      const inviteToken = String(body.inviteToken || urlToken || '').trim();
      let jobRole = String(body.role || '').trim();
      let companyName = String(body.company || '').trim();
      let jdText = String(body.jdText || '').trim();
      let experienceYears = Number(body.experienceYears || 0);
      let candidateName = String(body.candidateName || session?.full_name || 'Candidate').trim();
      let candidateEmail = String(body.candidateEmail || (session?.role === 'candidate' ? session.email : '')).trim().toLowerCase();
      let candidateUserId = body.candidateUserId ? Number(body.candidateUserId) : (session?.role === 'candidate' ? session.id : null);
      let applicationId = body.applicationId ? Number(body.applicationId) : null;

      if (mockInterviewId && !session) {
        const mRow = await db.prepare('SELECT * FROM mock_interviews WHERE id = ?').get(mockInterviewId);
        if (!mRow || !verifyInterviewToken(mRow.id, mRow.candidate_email, inviteToken)) {
          return sendJSON(res, 401, { error: 'Please sign in or open a valid assigned interview link.' });
        }
        jobRole = mRow.job_role || jobRole;
        companyName = mRow.company_name || companyName;
        jdText = mRow.jd_text || jdText;
        experienceYears = Number(mRow.experience_years || experienceYears || 0);
        candidateName = mRow.candidate_name || candidateName;
        candidateEmail = String(mRow.candidate_email || candidateEmail || '').toLowerCase();
        candidateUserId = mRow.candidate_user_id || candidateUserId;
        applicationId = mRow.application_id || applicationId;
      } else if (!session) {
        return sendJSON(res, 401, { error: 'Please sign in to start AI Mock Interview.' });
      }

      if (applicationId && session) {
        const app = await db.prepare(`
          SELECT ${APP_LIST_COLS_SQL}, COALESCE(NULLIF(a.custom_role, ''), j.title, '') as role_title,
                 COALESCE(NULLIF(a.custom_jd, ''), j.description, '') as effective_jd
          FROM applications a
          LEFT JOIN jobs j ON j.id = a.job_id
          WHERE a.id = ?
        `).get(applicationId);
        if (!app) return sendJSON(res, 404, { error: 'Application not found.' });
        if (session.role === 'candidate' && app.user_id !== session.id && app.email.toLowerCase() !== session.email.toLowerCase()) {
          return sendJSON(res, 403, { error: 'Access denied.' });
        }
        if (session.role === 'recruiter' && !await canRecruiterAccessApp(session, applicationId)) {
          return sendJSON(res, 403, { error: 'Access denied for this application.' });
        }
        jobRole = jobRole || app.role_title;
        companyName = companyName || app.current_company || '';
        jdText = jdText || app.effective_jd || '';
        experienceYears = experienceYears || Number(app.experience_years || 0);
        candidateName = app.full_name;
        candidateEmail = (app.email || '').toLowerCase();
        candidateUserId = app.user_id || candidateUserId;
      }

      if (!jobRole) {
        return sendJSON(res, 400, { error: 'Please enter a Target Role (or pick an application) to start the AI Mock Interview.' });
      }

      const generated = generateMockQuestions({
        role: jobRole,
        company: companyName,
        jdText,
        experienceYears,
        candidateName,
      });

      return sendJSON(res, 200, {
        mockInterviewId,
        candidateName,
        candidateEmail,
        candidateUserId,
        applicationId,
        jobRole,
        companyName,
        experienceYears,
        jdText,
        jdKeywords: generated.jdKeywords,
        questions: generated.questions,
      });
    }

    if (method === 'POST' && pathname === '/api/mock-interview/evaluate-answer') {
      const body = await readJSONBody(req);
      if (!session) {
        const mId = body.mockInterviewId ? Number(body.mockInterviewId) : null;
        const mRow = mId ? await db.prepare('SELECT id, candidate_email FROM mock_interviews WHERE id = ?').get(mId) : null;
        if (!mRow || !verifyInterviewToken(mRow.id, mRow.candidate_email, body.inviteToken || urlToken)) {
          return sendJSON(res, 401, { error: 'Please sign in or use a valid interview link.' });
        }
      }
      const evaluation = evaluateMockAnswer(body.question || {}, body.answer || '', body.jdKeywords || []);
      return sendJSON(res, 200, { evaluation });
    }

    if (method === 'POST' && pathname === '/api/mock-interview/complete') {
      const body = await readJSONBody(req);
      const mockInterviewId = body.mockInterviewId ? Number(body.mockInterviewId) : null;
      const inviteToken = String(body.inviteToken || urlToken || '').trim();
      const questions = Array.isArray(body.questions) ? body.questions : [];
      const answers = Array.isArray(body.answers) ? body.answers : [];
      const jobRole = String(body.jobRole || '').trim();
      if (!jobRole || !questions.length) {
        return sendJSON(res, 400, { error: 'Job role and questions are required to save a mock interview.' });
      }
      const existingRow = mockInterviewId
        ? await db.prepare('SELECT * FROM mock_interviews WHERE id = ?').get(mockInterviewId)
        : null;
      const hasValidInvite = existingRow && verifyInterviewToken(existingRow.id, existingRow.candidate_email, inviteToken);
      if (!session && !hasValidInvite) {
        return sendJSON(res, 401, { error: 'Please sign in or open a valid assigned interview link.' });
      }
      const candidateName = String(existingRow?.candidate_name || body.candidateName || session?.full_name || 'Candidate').trim();
      const candidateEmail = String(existingRow?.candidate_email || body.candidateEmail || (session?.role === 'candidate' ? session.email : '')).trim().toLowerCase();
      const candidateUserId = existingRow?.candidate_user_id ?? (body.candidateUserId ? Number(body.candidateUserId) : (session?.role === 'candidate' ? session.id : null));
      const applicationId = existingRow?.application_id ?? (body.applicationId ? Number(body.applicationId) : null);
      const companyName = String(existingRow?.company_name || body.companyName || '').trim();
      const experienceYears = Number(existingRow?.experience_years ?? body.experienceYears ?? 0);
      const jdText = String(existingRow?.jd_text || body.jdText || '').trim();
      const durationSeconds = Math.max(0, Math.round(Number(body.durationSeconds || 0)));

      const report = evaluateMockSession(questions, answers, jdText, jobRole);
      const completedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);

      let savedId = existingRow ? existingRow.id : null;
      if (existingRow) {
        await db.batch([
          {
            sql: `UPDATE mock_interviews
                  SET status = 'Completed',
                      questions_json = ?,
                      answers_json = ?,
                      overall_score = ?,
                      technical_score = ?,
                      communication_score = ?,
                      clarity_score = ?,
                      verdict = ?,
                      summary_feedback = ?,
                      duration_seconds = ?,
                      ai_engine = 'classic-qa',
                      completed_at = ?
                  WHERE id = ?`,
            args: [
              JSON.stringify(questions),
              JSON.stringify(report.details),
              report.overallScore,
              report.technicalScore,
              report.communicationScore,
              report.clarityScore,
              report.verdict,
              report.summaryFeedback,
              durationSeconds,
              completedAt,
              existingRow.id,
            ],
          },
          {
            sql: `INSERT INTO notifications (recipient_role, type, title, message, related_user_id)
                  VALUES ('admin', 'ai_interview_done', ?, ?, ?)`,
            args: [
              `AI Interview Completed: ${candidateName}`,
              `${candidateName} finished ${jobRole} (Classic Q&A) — Score: ${report.overallScore}% (${report.verdict}).`,
              candidateUserId,
            ],
          },
        ]);
      } else {
        const ins = await db.prepare(`
          INSERT INTO mock_interviews (
            conducted_by_user_id, conducted_by_role, candidate_user_id, candidate_name, candidate_email,
            application_id, job_role, company_name, experience_years, jd_text,
            questions_json, answers_json, overall_score, technical_score, communication_score,
            clarity_score, verdict, summary_feedback, duration_seconds
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          session.id,
          session.role,
          candidateUserId,
          candidateName,
          candidateEmail,
          applicationId,
          jobRole,
          companyName,
          experienceYears,
          jdText,
          JSON.stringify(questions),
          JSON.stringify(report.details),
          report.overallScore,
          report.technicalScore,
          report.communicationScore,
          report.clarityScore,
          report.verdict,
          report.summaryFeedback,
          durationSeconds
        );
        savedId = ins.lastInsertRowid;
      }

      return sendJSON(res, existingRow ? 200 : 201, {
        id: savedId,
        candidateName,
        jobRole,
        companyName,
        durationSeconds,
        ...report,
      });
    }

    if (method === 'GET' && pathname === '/api/mock-interview/history') {
      if (!session) return sendJSON(res, 401, { error: 'Please sign in to view AI interview history.' });
      const selCols = `m.id, m.conducted_by_user_id, m.conducted_by_role, m.candidate_user_id, m.candidate_name, m.candidate_email,
                 m.job_role, m.company_name, m.experience_years, m.overall_score, m.technical_score,
                 m.communication_score, m.clarity_score, m.verdict, m.duration_seconds, m.status,
                 m.round_type, m.voice_persona, m.due_date, m.assigned_by_name, m.ai_engine, m.created_at, m.completed_at,
                 u.full_name as conducted_by_name`;
      let rows = [];
      if (session.role === 'admin' || session.role === 'co_admin') {
        rows = await db.prepare(`
          SELECT ${selCols}
          FROM mock_interviews m
          LEFT JOIN users u ON u.id = m.conducted_by_user_id
          ORDER BY CASE WHEN m.status = 'Assigned' THEN 0 ELSE 1 END, m.id DESC
          LIMIT 250
        `).all();
      } else if (session.role === 'recruiter') {
        rows = await db.prepare(`
          SELECT ${selCols}
          FROM mock_interviews m
          LEFT JOIN users u ON u.id = m.conducted_by_user_id
          WHERE m.conducted_by_user_id = ?
             OR m.candidate_user_id IN (SELECT id FROM users WHERE role = 'candidate' AND assigned_recruiter_id = ?)
             OR lower(m.candidate_email) IN (SELECT lower(email) FROM users WHERE role = 'candidate' AND assigned_recruiter_id = ?)
          ORDER BY CASE WHEN m.status = 'Assigned' THEN 0 ELSE 1 END, m.id DESC
          LIMIT 200
        `).all(session.id, session.id, session.id);
      } else {
        rows = await db.prepare(`
          SELECT ${selCols}
          FROM mock_interviews m
          LEFT JOIN users u ON u.id = m.conducted_by_user_id
          WHERE m.conducted_by_user_id = ?
             OR m.candidate_user_id = ?
             OR lower(m.candidate_email) = lower(?)
          ORDER BY CASE WHEN m.status = 'Assigned' THEN 0 ELSE 1 END, m.id DESC
          LIMIT 100
        `).all(session.id, session.id, session.email);
      }
      return sendJSON(res, 200, {
        interviews: rows.map((r) => ({ ...r, invite_token: signInterviewToken(r.id, r.candidate_email) })),
      });
    }

    const mockIdMatch = pathname.match(/^\/api\/mock-interview\/(\d+)$/);
    if (mockIdMatch) {
      const mockId = Number(mockIdMatch[1]);
      const row = await db.prepare(`
        SELECT m.*, u.full_name as conducted_by_name
        FROM mock_interviews m
        LEFT JOIN users u ON u.id = m.conducted_by_user_id
        WHERE m.id = ?
      `).get(mockId);
      if (!row) return sendJSON(res, 404, { error: 'Mock interview not found.' });

      const hasValidInvite = verifyInterviewToken(row.id, row.candidate_email, urlToken);
      const isAdmin = Boolean(session && (session.role === 'admin' || session.role === 'co_admin'));
      const isOwner = Boolean(session && row.conducted_by_user_id === session.id);
      const isCandidateMatch = Boolean(session && (row.candidate_user_id === session.id || (row.candidate_email && row.candidate_email.toLowerCase() === session.email.toLowerCase())));
      let isAssignedRecruiter = false;
      if (session && session.role === 'recruiter' && (row.candidate_user_id || row.candidate_email)) {
        const assigned = await db.prepare(`
          SELECT id FROM users
          WHERE role = 'candidate' AND assigned_recruiter_id = ?
            AND (id = ? OR lower(email) = lower(?))
          LIMIT 1
        `).get(session.id, row.candidate_user_id || -1, row.candidate_email || '');
        isAssignedRecruiter = Boolean(assigned);
      }

      if (method === 'GET') {
        if (!hasValidInvite && !isAdmin && !isOwner && !isCandidateMatch && !isAssignedRecruiter) {
          return sendJSON(res, session ? 403 : 401, { error: session ? 'Access denied.' : 'This interview link is invalid or requires sign-in.' });
        }
        return sendJSON(res, 200, {
          interview: {
            ...row,
            invite_token: signInterviewToken(row.id, row.candidate_email),
            questions: JSON.parse(row.questions_json || '[]'),
            details: JSON.parse(row.answers_json || '[]'),
            transcript: JSON.parse(row.transcript_json || '[]'),
            strengths: JSON.parse(row.strengths_json || '[]'),
            redFlags: JSON.parse(row.red_flags_json || '[]'),
          },
        });
      }

      if (method === 'DELETE') {
        if (!session) return sendJSON(res, 401, { error: 'Please sign in to delete this mock interview.' });
        if (!isAdmin && !isOwner) {
          return sendJSON(res, 403, { error: 'Only the creator or an Admin can delete this mock interview.' });
        }
        await db.prepare('DELETE FROM mock_interviews WHERE id = ?').run(mockId);
        return sendJSON(res, 200, { ok: true });
      }
    }
  }

  return sendJSON(res, 404, { error: 'API route not found.' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      return await handleAPI(req, res, url);
    }
    return serveStaticFile(req, res, url.pathname);
  } catch (err) {
    console.error('Server error:', err);
    if (!res.headersSent) {
      return sendJSON(res, 500, { error: err.message || 'Internal server error.' });
    }
  }
});

const isVercel = Boolean(process.env.VERCEL);
if (!isVercel) {
  initDb().then(() => {
    server.listen(PORT, () => {
      console.log(`\n========================================`);
    console.log(`  ASCENSO AI — HRMS & Talent Portal`);
    console.log(`  URL: http://localhost:${PORT}`);
    console.log(`  DB:  ${db.engineName}`);
      console.log(`========================================\n`);
    });
  }).catch((err) => {
    console.error('Database initialization failed:', err);
    process.exit(1);
  });
}

module.exports = server;
