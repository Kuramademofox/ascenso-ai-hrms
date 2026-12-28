'use strict';

const DEFAULT_NOTIFY_EMAIL = 'ascensolahari@gmail.com';
const DEFAULT_FROM_EMAIL = 'ASCENSO AI <onboarding@resend.dev>';

function getNotifyEmail() {
  return String(process.env.NOTIFY_EMAIL || DEFAULT_NOTIFY_EMAIL).trim() || DEFAULT_NOTIFY_EMAIL;
}

function getFromEmail() {
  return String(process.env.MAIL_FROM || DEFAULT_FROM_EMAIL).trim() || DEFAULT_FROM_EMAIL;
}

function isEmailConfigured() {
  return Boolean((process.env.RESEND_API_KEY || '').trim() || (process.env.RESUME_WEBHOOK_URL || '').trim());
}

function isOtpEmailConfigured() {
  return Boolean((process.env.RESEND_API_KEY || '').trim());
}

function stripDataUrlPrefix(base64Str) {
  if (!base64Str) return '';
  const s = String(base64Str);
  return s.includes(',') ? s.split(',')[1] : s;
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

async function sendResendEmail({ to, subject, html, text, attachments = [] }) {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) return { sent: false, reason: 'RESEND_API_KEY not set' };

  const payload = {
    from: getFromEmail(),
    to: Array.isArray(to) ? to : [to],
    subject,
    html,
    text,
  };
  if (attachments.length) {
    payload.attachments = attachments;
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Resend HTTP ${res.status}: ${errText}`);
  }
  const data = await res.json().catch(() => ({}));
  return { sent: true, provider: 'resend', id: data.id || '' };
}

async function sendResumeEmail(info) {
  const notifyTo = getNotifyEmail();
  const webhookUrl = String(process.env.RESUME_WEBHOOK_URL || '').trim();
  const resendKey = String(process.env.RESEND_API_KEY || '').trim();

  if (!resendKey && !webhookUrl) {
    return { sent: false, to: notifyTo, reason: 'No RESEND_API_KEY or RESUME_WEBHOOK_URL configured' };
  }

  const rawBase64 = stripDataUrlPrefix(info.resumeBase64);
  const fileName = info.resumeFileName || 'resume.pdf';

  // Option 1: Resend API (preferred — attaches real resume file straight to ascensolahari@gmail.com)
  if (resendKey) {
    const subject = `[ASCENSO AI Resume] ${info.fullName} — ${info.roleTitle}${info.companyName ? ` @ ${info.companyName}` : ''} (ATS ${info.atsScore}/100)`;
    const rows = [
      ['Company', info.companyName || '—'],
      ['Candidate Name', info.fullName],
      ['Email', info.email],
      ['Phone', info.phone || '—'],
      ['Role', info.roleTitle],
      ['Location', info.location || '—'],
      ['Experience', `${info.experienceYears || 0} yrs`],
      ['ATS Score', `${info.atsScore}/100`],
      ['Submitted By', info.submittedBy || 'Public Careers Page'],
      ['Resume File', rawBase64 ? fileName : 'No file uploaded'],
    ];
    const html = `
      <div style="font-family:Inter,Arial,sans-serif;max-width:640px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
        <div style="background:linear-gradient(135deg,#4f46e5,#7c3aed,#ec4899);color:#fff;padding:18px 22px;">
          <h2 style="margin:0;font-size:18px;">New Resume Collected — ASCENSO AI</h2>
        </div>
        <div style="padding:20px 22px;">
          <table style="width:100%;border-collapse:collapse;font-size:14px;">
            ${rows.map(([k, v]) => `<tr><td style="padding:7px 0;border-bottom:1px solid #f1f5f9;font-weight:700;color:#312e81;width:150px;">${escapeHtml(k)}</td><td style="padding:7px 0;border-bottom:1px solid #f1f5f9;color:#334155;">${escapeHtml(v)}</td></tr>`).join('')}
          </table>
          ${info.jd ? `<h3 style="margin:18px 0 6px;font-size:14px;color:#312e81;">Job Description</h3><pre style="white-space:pre-wrap;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px;font-size:12px;color:#475569;">${escapeHtml(String(info.jd).slice(0, 6000))}</pre>` : ''}
          <p style="margin-top:16px;font-size:12px;color:#64748b;">This resume was forwarded directly to ${escapeHtml(notifyTo)} so binary files are not stored inside Turso.</p>
        </div>
      </div>`;
    const text = rows.map(([k, v]) => `${k}: ${v}`).join('\n') + (info.jd ? `\n\nJD:\n${String(info.jd).slice(0, 6000)}` : '');
    const attachments = rawBase64 ? [{ filename: fileName, content: rawBase64 }] : [];
    try {
      const result = await sendResendEmail({ to: notifyTo, subject, html, text, attachments });
      return { ...result, to: notifyTo };
    } catch (err) {
      console.error('[MAILER RESEND ERROR]', err.message);
      if (!webhookUrl) return { sent: false, to: notifyTo, reason: err.message };
    }
  }

  // Option 2: Google Apps Script Webhook (emails Gmail and/or saves file to Google Drive)
  if (webhookUrl) {
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: notifyTo,
          companyName: info.companyName || '',
          fullName: info.fullName,
          email: info.email,
          phone: info.phone || '',
          roleTitle: info.roleTitle,
          location: info.location || '',
          experienceYears: info.experienceYears || 0,
          atsScore: info.atsScore,
          submittedBy: info.submittedBy || 'Public Careers Page',
          jd: String(info.jd || '').slice(0, 6000),
          resumeFileName: rawBase64 ? fileName : '',
          resumeBase64: rawBase64,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
      let driveUrl = '';
      const rawText = await res.text().catch(() => '');
      try {
        const parsed = JSON.parse(rawText);
        if (parsed && typeof parsed.driveUrl === 'string' && /^https:\/\/drive\.google\.com\//i.test(parsed.driveUrl)) {
          driveUrl = parsed.driveUrl;
        }
      } catch {}
      return { sent: true, provider: 'gdrive_webhook', to: notifyTo, driveUrl };
    } catch (err) {
      console.error('[MAILER WEBHOOK ERROR]', err.message);
      return { sent: false, to: notifyTo, reason: err.message };
    }
  }

  return { sent: false, to: notifyTo, reason: 'No provider succeeded' };
}

async function sendOtpEmail(toEmail, subject, heading, otpCode, note) {
  if (!isOtpEmailConfigured()) return { sent: false };
  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
      <div style="background:linear-gradient(135deg,#4f46e5,#7c3aed);color:#fff;padding:16px 20px;">
        <h2 style="margin:0;font-size:17px;">${escapeHtml(heading)}</h2>
      </div>
      <div style="padding:22px 20px;text-align:center;">
        <div style="font-size:32px;font-weight:800;letter-spacing:6px;color:#312e81;background:#eef2ff;padding:14px;border-radius:10px;margin:10px 0 14px;">${escapeHtml(otpCode)}</div>
        <p style="font-size:13px;color:#475569;margin:0;">${escapeHtml(note)}</p>
      </div>
    </div>`;
  try {
    return await sendResendEmail({
      to: toEmail,
      subject,
      html,
      text: `${heading}\nYour code: ${otpCode}\n${note}`,
    });
  } catch (err) {
    console.error('[MAILER OTP ERROR]', err.message);
    return { sent: false, reason: err.message };
  }
}

module.exports = {
  DEFAULT_NOTIFY_EMAIL,
  getNotifyEmail,
  isEmailConfigured,
  isOtpEmailConfigured,
  sendResumeEmail,
  sendOtpEmail,
};
