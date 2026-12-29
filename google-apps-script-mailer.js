/**
 * ASCENSO AI — Free Gmail Email Sender (Google Apps Script Web App)
 * Sends interview & AI Interview Studio invite emails directly from careers.ascensoai@gmail.com
 *
 * SETUP (2 minutes, 100% free, zero passwords needed):
 * 1. Sign in to https://script.google.com as careers.ascensoai@gmail.com
 * 2. Click "New project", paste this entire file, and save.
 * 3. (Optional security) Project Settings -> Script Properties -> Add:
 *      MAIL_WEBHOOK_SECRET = <any random secret phrase>
 *    (and add the exact same value to .env and Vercel env vars.)
 * 4. Click "Deploy" -> "New deployment" -> Type: "Web app"
 *      - Execute as: "Me (careers.ascensoai@gmail.com)"
 *      - Who has access: "Anyone"
 * 5. Authorize Gmail permission when prompted.
 * 6. Copy the deployed Web App URL (https://script.google.com/macros/s/.../exec)
 * 7. Add it to your local .env AND Vercel Project Settings -> Environment Variables:
 *      MAIL_WEBHOOK_URL=https://script.google.com/macros/s/.../exec
 */

function doPost(e) {
  try {
    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');

    // Optional shared secret check
    var expectedSecret = PropertiesService.getScriptProperties().getProperty('MAIL_WEBHOOK_SECRET') || '';
    if (expectedSecret && payload.secret !== expectedSecret) {
      return jsonOut({ ok: false, error: 'Unauthorized' });
    }

    var to = String(payload.to || '').trim();
    var subject = String(payload.subject || 'Interview Invitation — ASCENSO AI').trim();
    var text = String(payload.text || '').trim();
    var html = String(payload.html || '').trim();

    if (!to || to.indexOf('@') === -1) {
      return jsonOut({ ok: false, error: 'Invalid recipient email' });
    }

    MailApp.sendEmail({
      to: to,
      subject: subject,
      body: text || 'You have an interview invitation from ASCENSO AI.',
      htmlBody: html || undefined,
      name: 'ASCENSO AI',
    });

    return jsonOut({ ok: true, sent: true, to: to });
  } catch (err) {
    return jsonOut({ ok: false, sent: false, error: String(err && err.message ? err.message : err) });
  }
}

function doGet() {
  return jsonOut({ ok: true, service: 'ASCENSO AI Gmail Mailer' });
}

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
