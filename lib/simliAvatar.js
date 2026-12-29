'use strict';

// Zero-dependency Simli Real-Time Lip-Sync Video Avatar helper
// Pairs directly with Gemini Live audio: browser streams 16kHz PCM16 chunks over WebSocket,
// and Simli renders a real blinking, lip-syncing human video interviewer over WebRTC.

const SIMLI_API_BASE = 'https://api.simli.ai';
const DEFAULT_FACE_ID = '14c60d62-6ebf-424d-b626-1f4f91c33b04';

function getSimliApiKey() {
  return String(process.env.SIMLI_API_KEY || '').trim();
}

function isSimliConfigured() {
  return Boolean(getSimliApiKey());
}

function getFaceIdForPersona(voicePersona = 'Aoede') {
  const globalDefault = String(process.env.SIMLI_FACE_ID || DEFAULT_FACE_ID).trim() || DEFAULT_FACE_ID;
  const map = {
    Aoede: String(process.env.SIMLI_FACE_ARIA || '').trim(),
    Kore: String(process.env.SIMLI_FACE_MEERA || '').trim(),
    Puck: String(process.env.SIMLI_FACE_ARJUN || '').trim(),
    Charon: String(process.env.SIMLI_FACE_VIKRAM || '').trim(),
  };
  return map[voicePersona] || globalDefault;
}

async function createSimliP2PSession({ voicePersona = 'Aoede', maxSessionLength = 1800, maxIdleTime = 300 } = {}) {
  const apiKey = getSimliApiKey();
  if (!apiKey) {
    throw new Error('SIMLI_API_KEY is not configured on this server.');
  }
  const faceId = getFaceIdForPersona(voicePersona);

  const [tokenRes, iceRes] = await Promise.all([
    fetch(`${SIMLI_API_BASE}/compose/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-simli-api-key': apiKey,
      },
      body: JSON.stringify({
        config: {
          faceId,
          handleSilence: true,
          maxSessionLength: Number(maxSessionLength) || 1800,
          maxIdleTime: Number(maxIdleTime) || 300,
        },
      }),
      signal: AbortSignal.timeout(12000),
    }),
    fetch(`${SIMLI_API_BASE}/compose/ice`, {
      method: 'GET',
      headers: { 'x-simli-api-key': apiKey },
      signal: AbortSignal.timeout(12000),
    }),
  ]);

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => '');
    throw new Error(`Simli token error (${tokenRes.status}): ${errText.slice(0, 220)}`);
  }

  const tokenData = await tokenRes.json().catch(() => ({}));
  const sessionToken = String(tokenData.session_token || tokenData.token || '').trim();
  if (!sessionToken) {
    throw new Error('Simli did not return a session token.');
  }

  let iceServers = [{ urls: ['stun:stun.l.google.com:19302'] }];
  if (iceRes.ok) {
    const iceData = await iceRes.json().catch(() => null);
    if (Array.isArray(iceData)) iceServers = iceData;
    else if (Array.isArray(iceData?.iceServers)) iceServers = iceData.iceServers;
  }

  return {
    sessionToken,
    faceId,
    iceServers,
    wsUrl: `wss://api.simli.ai/compose/webrtc/p2p?session_token=${encodeURIComponent(sessionToken)}`,
  };
}

module.exports = {
  isSimliConfigured,
  getFaceIdForPersona,
  createSimliP2PSession,
};
