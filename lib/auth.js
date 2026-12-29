'use strict';

const crypto = require('node:crypto');

// ================= Password Hashing (scrypt + random salt) =================
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!password || !storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

// ================= Token Hashing & Random Generation =================
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function generateNumericOTP(digits = 6) {
  const max = 10 ** digits;
  const num = crypto.randomInt(0, max);
  return String(num).padStart(digits, '0');
}

function generateBackupCodes(count = 6) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(4).toString('hex').toUpperCase();
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}`);
  }
  return codes;
}

// ================= RFC 6238 TOTP (Google Authenticator / Authy) =================
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < buffer.length; i++) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTOTPSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function generateTOTP(secret, timeStepOffset = 0, stepSeconds = 30, digits = 6) {
  const key = base32Decode(secret);
  const counter = Math.floor(Date.now() / 1000 / stepSeconds) + timeStepOffset;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

function verifyTOTP(secret, token, window = 1) {
  const clean = String(token || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  for (let offset = -window; offset <= window; offset++) {
    const expected = generateTOTP(secret, offset);
    if (crypto.timingSafeEqual(Buffer.from(clean), Buffer.from(expected))) {
      return true;
    }
  }
  return false;
}

function buildOtpAuthURI(secret, email, issuer = 'ASCENSO AI') {
  const label = encodeURIComponent(`${issuer}:${email}`);
  const iss = encodeURIComponent(issuer);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${iss}&digits=6&period=30`;
}

// ================= Cookie Parsing =================
function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

// ================= Field Encryption (AES-256-GCM for sensitive PII like SSN) =================
function getFieldEncryptionKey() {
  // Set SSN_ENCRYPTION_KEY in production env vars to isolate from other secrets
  const secret = String(process.env.SSN_ENCRYPTION_KEY || process.env.TURSO_AUTH_TOKEN || 'ascenso-local-dev-ssn-key-v1');
  return crypto.createHash('sha256').update(secret).digest();
}

function encryptField(plainText) {
  const val = String(plainText || '').trim();
  if (!val) return '';
  const key = getFieldEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(val, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptField(payload) {
  if (!payload || typeof payload !== 'string') return '';
  if (!payload.startsWith('v1:')) return payload;
  try {
    const [, ivHex, tagHex, dataHex] = payload.split(':');
    const key = getFieldEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return '';
  }
}

function extractSSNLast4(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : digits;
}

function maskSSN(last4) {
  const clean = String(last4 || '').replace(/\D/g, '');
  return clean ? `***-**-${clean}` : '';
}

// ================= Signed Invite Tokens (zero-login links for assigned AI interviews) =================
function getInviteSigningKey() {
  const secret = String(process.env.INVITE_TOKEN_SECRET || process.env.SSN_ENCRYPTION_KEY || process.env.TURSO_AUTH_TOKEN || 'ascenso-local-dev-invite-key-v1');
  return crypto.createHash('sha256').update(`ascenso-ai-invite:${secret}`).digest();
}

function signInterviewToken(mockInterviewId, candidateEmail = '') {
  const id = String(Number(mockInterviewId) || '');
  if (!id) return '';
  const emailNorm = String(candidateEmail || '').trim().toLowerCase();
  return crypto
    .createHmac('sha256', getInviteSigningKey())
    .update(`mock-interview:${id}:${emailNorm}`)
    .digest('hex')
    .slice(0, 32);
}

function verifyInterviewToken(mockInterviewId, candidateEmail, token) {
  const given = String(token || '').trim().toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(given)) return false;
  const expected = signInterviewToken(mockInterviewId, candidateEmail);
  if (expected.length !== given.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

module.exports = {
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
};
