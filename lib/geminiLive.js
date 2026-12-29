'use strict';

// Zero-dependency Google Gemini Live API helper (ephemeral tokens + real-time voice setup + AI scorecard grading)
const DEFAULT_LIVE_MODEL = process.env.GEMINI_LIVE_MODEL || 'models/gemini-3.8-live';
const FALLBACK_LIVE_MODELS = [
  'models/gemini-3.1-flash-live-preview',
  'models/gemini-2.5-flash-native-audio-latest',
];
const EVAL_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];

const VOICE_PERSONAS = {
  Aoede: { label: 'Aria (Warm Female)', gender: 'female', style: 'warm, articulate, encouraging yet thorough senior hiring manager' },
  Kore: { label: 'Meera (Calm HR Female)', gender: 'female', style: 'calm, empathetic, structured HR & behavioral interviewer' },
  Puck: { label: 'Arjun (Friendly Tech Lead)', gender: 'male', style: 'friendly, energetic, pragmatic senior engineering lead' },
  Charon: { label: 'Vikram (Executive Panelist)', gender: 'male', style: 'composed, analytical, crisp client-round interviewer' },
};

function getGeminiKey() {
  return (process.env.GEMINI_API_KEY || '').trim();
}

function isGeminiConfigured() {
  return Boolean(getGeminiKey());
}

function buildInterviewerSystemPrompt({ candidateName, jobRole, companyName, experienceYears, jdText, roundType, personaKey }) {
  const persona = VOICE_PERSONAS[personaKey] || VOICE_PERSONAS.Aoede;
  const expText = Number(experienceYears) > 0 ? `${experienceYears} years of experience` : 'experience as described by the candidate';
  const jdSnippet = String(jdText || '').trim().slice(0, 4000);
  return [
    `You are ${persona.label.split(' ')[0]}, a real-time humanoid AI interviewer at ASCENSO AI conducting a live ${roundType || 'Technical Screening'} interview.`,
    `Your personality: ${persona.style}. Speak naturally like a thoughtful human interviewer — concise, conversational, warm, and genuinely attentive.`,
    `Candidate: ${candidateName || 'Candidate'} (${expText}).`,
    `Target Role: ${jobRole || 'Software Professional'}${companyName ? ` for client/company ${companyName}` : ''}.`,
    jdSnippet ? `Job Description (use this to tailor questions and technical follow-ups):\n${jdSnippet}` : '',
    '',
    'LIVE CONVERSATION RULES (VERY IMPORTANT):',
    '- Keep every spoken turn natural and concise (1 to 3 short sentences, never read long bullet lists aloud).',
    '- Start by greeting the candidate warmly by first name, introducing yourself in one line, and asking them to briefly walk through their background.',
    '- Listen carefully to what the candidate actually says. Acknowledge specific details naturally ("That makes sense...", "Interesting — you mentioned SQL pipelines...") and ask sharp, relevant follow-up questions instead of jumping blindly to a script.',
    '- Cover 5 to 6 meaningful areas naturally across the call: (1) Intro & role fit, (2) Core hands-on skill from the JD, (3) Real project deep-dive & trade-offs, (4) Troubleshooting/problem solving, (5) Stakeholder/client communication, (6) Measurable impact & closing question.',
    '- If an answer is vague or skips results, gently probe deeper once ("Could you share a specific example or measurable outcome?").',
    '- If the candidate asks a clarifying question, answer helpfully and stay in character.',
    '- When you have covered 5–6 areas, thank them sincerely, tell them Ascenso AI will share their feedback scorecard shortly, and say goodbye clearly.',
  ].filter(Boolean).join('\n');
}

async function createEphemeralLiveToken(context) {
  const key = getGeminiKey();
  if (!key) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  const personaKey = VOICE_PERSONAS[context.voicePersona] ? context.voicePersona : 'Aoede';
  const model = process.env.GEMINI_LIVE_MODEL || DEFAULT_LIVE_MODEL;

  const res = await fetch(`https://generativelanguage.googleapis.com/v1alpha/auth_tokens?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uses: 2,
      expireTime: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini Live token error (${res.status}): ${errText.slice(0, 220)}`);
  }
  const data = await res.json();
  if (!data?.name) {
    throw new Error('Gemini did not return an ephemeral auth token.');
  }

  return {
    token: data.name,
    wsUrl: `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(data.name)}`,
    model,
    fallbackModels: FALLBACK_LIVE_MODELS.filter((m) => m !== model),
    voiceName: personaKey,
    personaLabel: VOICE_PERSONAS[personaKey].label,
    systemInstruction: buildInterviewerSystemPrompt({ ...context, personaKey }),
  };
}

function buildFallbackTranscriptEval({ transcript, jobRole, jdText }) {
  const userTurns = (transcript || []).filter((t) => t.speaker === 'candidate' && String(t.text || '').trim().length > 0);
  const fullText = userTurns.map((t) => t.text).join(' ');
  const words = fullText.trim() ? fullText.trim().split(/\s+/).length : 0;
  const turns = userTurns.length;

  let communication = Math.min(92, Math.max(30, 35 + turns * 9 + Math.min(20, Math.floor(words / 18))));
  let technical = 45;
  const jdLower = String(`${jobRole || ''} ${jdText || ''}`).toLowerCase();
  const ansLower = fullText.toLowerCase();
  const techWords = jdLower.match(/\b[a-z][a-z0-9+#.]{2,}\b/g) || [];
  const uniq = [...new Set(techWords)].filter((w) => !/^(the|and|for|with|from|that|this|have|will|your|about|team|role|years|work|using|experience)$/.test(w)).slice(0, 20);
  const hits = uniq.filter((w) => ansLower.includes(w));
  if (uniq.length) technical = Math.min(94, Math.max(30, Math.round(35 + (hits.length / Math.min(10, uniq.length)) * 60)));

  let clarity = 45;
  if (/\d+%|\b\d+\s*(yrs?|years?|months?|users?|clients?|hours?|days?|ms|k|m)\b/i.test(fullText)) clarity += 25;
  if (/\b(i built|i led|i designed|i implemented|i managed|result|outcome|impact|example|first|then|finally)\b/i.test(fullText)) clarity += 20;
  clarity = Math.min(95, clarity);

  const overallScore = turns === 0 ? 0 : Math.round(technical * 0.4 + communication * 0.3 + clarity * 0.3);
  const verdict = overallScore >= 82 ? 'Strong Hire' : (overallScore >= 70 ? 'Interview Ready' : (overallScore >= 52 ? 'Almost Ready' : 'Needs Practice'));

  return {
    overallScore,
    technicalScore: turns === 0 ? 0 : technical,
    communicationScore: turns === 0 ? 0 : communication,
    clarityScore: turns === 0 ? 0 : clarity,
    verdict,
    summaryFeedback: turns === 0
      ? 'No candidate speech was captured during the live session. Ensure microphone permission is granted and retry.'
      : `Candidate completed ${turns} live spoken turns (~${words} words). ${hits.length ? `Demonstrated alignment on: ${hits.slice(0, 5).join(', ')}.` : 'Encourage deeper use of role-specific terms and quantified results.'}`,
    strengths: hits.length ? [`Mentioned relevant role terms: ${hits.slice(0, 5).join(', ')}.`, `Completed ${turns} interactive turns smoothly.`] : ['Completed the live interactive interview session.'],
    redFlags: turns < 3 ? ['Very few candidate responses captured — verify depth before client submission.'] : (words < 80 ? ['Brief answers — candidate should elaborate with concrete project stories.'] : []),
    details: userTurns.map((t, i) => ({
      questionId: i + 1,
      category: `Live Turn ${i + 1}`,
      prompt: (transcript[Math.max(0, transcript.indexOf(t) - 1)]?.speaker === 'ai' ? transcript[transcript.indexOf(t) - 1].text : 'Live AI Question'),
      answer: t.text,
      score: overallScore,
      technical,
      communication,
      clarity,
      strengths: [],
      improvements: [],
    })),
    aiEngine: 'built-in-fallback',
  };
}

async function evaluateLiveTranscript({ candidateName, jobRole, companyName, jdText, roundType, transcript }) {
  const key = getGeminiKey();
  const cleanTranscript = (Array.isArray(transcript) ? transcript : [])
    .map((t) => ({
      speaker: t.speaker === 'ai' ? 'ai' : 'candidate',
      text: String(t.text || '').trim(),
      ts: t.ts || '',
    }))
    .filter((t) => t.text.length > 0);

  if (!cleanTranscript.some((t) => t.speaker === 'candidate') || !key) {
    return buildFallbackTranscriptEval({ transcript: cleanTranscript, jobRole, jdText });
  }

  const formatted = cleanTranscript.map((t) => `${t.speaker === 'ai' ? 'INTERVIEWER' : 'CANDIDATE'}: ${t.text}`).join('\n');
  const prompt = `You are an expert technical recruiter and hiring manager evaluating a real live voice interview.
Return STRICT JSON ONLY (no markdown fences) matching this schema:
{
  "overallScore": 0-100,
  "technicalScore": 0-100,
  "communicationScore": 0-100,
  "clarityScore": 0-100,
  "verdict": "Strong Hire" | "Interview Ready" | "Almost Ready" | "Needs Practice",
  "summaryFeedback": "2-3 crisp sentences giving an honest hiring recommendation.",
  "strengths": ["up to 4 specific strengths quoting evidence from the transcript"],
  "redFlags": ["up to 3 honest gaps or concerns, empty array if none"],
  "questionEvaluations": [
    {
      "category": "short label",
      "prompt": "what interviewer asked",
      "answer": "what candidate answered",
      "score": 0-100,
      "strengths": ["short point"],
      "improvements": ["short actionable tip"]
    }
  ]
}

Candidate: ${candidateName || 'Candidate'}
Role: ${jobRole || 'Professional'} ${companyName ? `at ${companyName}` : ''}
Round: ${roundType || 'Technical Screening'}
JD: ${String(jdText || '').slice(0, 2500)}

TRANSCRIPT:
${formatted.slice(0, 12000)}`;

  for (const model of EVAL_MODELS) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.25,
            responseMimeType: 'application/json',
          },
        }),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
      const parsed = JSON.parse(cleaned);
      const clamp = (n) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
      const allowedVerdicts = new Set(['Strong Hire', 'Interview Ready', 'Almost Ready', 'Needs Practice']);
      const verdict = allowedVerdicts.has(parsed.verdict) ? parsed.verdict : 'Almost Ready';
      const details = Array.isArray(parsed.questionEvaluations)
        ? parsed.questionEvaluations.map((q, idx) => ({
            questionId: idx + 1,
            category: String(q.category || `Round Q${idx + 1}`),
            prompt: String(q.prompt || ''),
            answer: String(q.answer || ''),
            score: clamp(q.score),
            strengths: Array.isArray(q.strengths) ? q.strengths.map(String) : [],
            improvements: Array.isArray(q.improvements) ? q.improvements.map(String) : [],
          }))
        : [];
      return {
        overallScore: clamp(parsed.overallScore),
        technicalScore: clamp(parsed.technicalScore),
        communicationScore: clamp(parsed.communicationScore),
        clarityScore: clamp(parsed.clarityScore),
        verdict,
        summaryFeedback: String(parsed.summaryFeedback || 'Live interview completed and evaluated by Ascenso AI.'),
        strengths: Array.isArray(parsed.strengths) ? parsed.strengths.map(String).slice(0, 5) : [],
        redFlags: Array.isArray(parsed.redFlags) ? parsed.redFlags.map(String).slice(0, 4) : [],
        details,
        aiEngine: 'Ascenso AI',
      };
    } catch {
      // try next model
    }
  }

  return buildFallbackTranscriptEval({ transcript: cleanTranscript, jobRole, jdText });
}

module.exports = {
  VOICE_PERSONAS,
  isGeminiConfigured,
  createEphemeralLiveToken,
  evaluateLiveTranscript,
};
