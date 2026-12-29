'use strict';

const { extractKeywords } = require('./ats');

function pickKeywords(role, jdText, max = 10) {
  const combined = `${role || ''} ${jdText || ''}`.trim();
  const raw = extractKeywords(combined);
  const cleaned = raw
    .map((k) => String(k || '').trim())
    .filter((k) => k.length >= 2 && !/^(the|and|for|with|job|role|work|team|company|client|position)$/i.test(k));
  return [...new Set(cleaned)].slice(0, max);
}

function titleCase(str) {
  return String(str || '').replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

function generateMockQuestions({ role = 'Software Engineer', company = '', jdText = '', experienceYears = 0, candidateName = 'Candidate' }) {
  const cleanRole = String(role || 'Software Engineer').trim();
  const cleanCompany = String(company || '').trim();
  const exp = Number(experienceYears) || 0;
  const kws = pickKeywords(cleanRole, jdText, 12);
  const primarySkill = kws[0] ? titleCase(kws[0]) : cleanRole;
  const secondarySkill = kws[1] ? titleCase(kws[1]) : 'problem solving';
  const tertiarySkill = kws[2] ? titleCase(kws[2]) : 'system quality';
  const companyPhrase = cleanCompany ? ` at ${cleanCompany}` : '';
  const seniorityHint = exp >= 5
    ? 'Highlight leadership, trade-offs, and measurable business impact.'
    : (exp >= 2 ? 'Focus on hands-on ownership and concrete project outcomes.' : 'Walk through your strongest project, coursework, or internship example.');

  const questions = [
    {
      id: 1,
      category: 'Introduction & Fit',
      prompt: `Hello ${candidateName}! I'm Ascenso AI, your robotic interviewer today. Please introduce yourself and explain why your background is a strong match for the ${cleanRole} role${companyPhrase}.`,
      targetKeywords: kws.slice(0, 4),
      tip: `Connect 2–3 key skills (${kws.slice(0, 3).map(titleCase).join(', ') || cleanRole}) directly to the role. ${seniorityHint}`,
    },
    {
      id: 2,
      category: 'Core Technical Depth',
      prompt: `Looking at the ${cleanRole} job requirements, ${primarySkill} is a core skill. Can you walk me through a real project where you applied ${primarySkill} and explain the key technical decisions you made?`,
      targetKeywords: [kws[0], kws[3], kws[4]].filter(Boolean),
      tip: `Describe the problem, why you chose ${primarySkill}, challenges faced, and quantifiable results (e.g., latency, cost, accuracy, or time saved).`,
    },
    {
      id: 3,
      category: 'JD Scenario & Architecture',
      prompt: `Imagine you join${companyPhrase} as a ${cleanRole} and need to deliver a high-priority feature involving ${secondarySkill}${kws[2] ? ` and ${tertiarySkill}` : ''}. How would you design, test, and roll it out safely?`,
      targetKeywords: [kws[1], kws[2], 'testing', 'performance', 'security'].filter(Boolean),
      tip: 'Break down requirements, edge cases, testing strategy, monitoring/rollback plan, and stakeholder communication.',
    },
    {
      id: 4,
      category: 'Troubleshooting & Debugging',
      prompt: `Tell me about a tough production issue, defect, or blocker you faced in a past role related to ${cleanRole}. How did you isolate the root cause and prevent it from happening again?`,
      targetKeywords: ['root cause', 'metrics', 'testing', 'monitoring', kws[0]].filter(Boolean),
      tip: 'Use the STAR format: Situation → Task → Action (debugging steps) → Result (metrics & prevention).',
    },
    {
      id: 5,
      category: 'Collaboration & Client Handling',
      prompt: `In client-facing ${cleanRole} assignments, priorities often shift unexpectedly. Describe a time you managed changing requirements, tight deadlines, or disagreement with a stakeholder.`,
      targetKeywords: ['stakeholder', 'communication', 'deadline', 'priority', 'team'].filter(Boolean),
      tip: 'Show calm, structured communication, expectation setting, and how you aligned everyone on an outcome.',
    },
    {
      id: 6,
      category: 'Ownership & Impact',
      prompt: `To wrap up: what is the single proudest measurable achievement of your career so far, and what would you focus on during your first 90 days as a ${cleanRole}${companyPhrase}?`,
      targetKeywords: kws.slice(0, 5),
      tip: 'Include at least one concrete number (%, $, hours saved, users, SLA) and a clear 30-60-90 day plan.',
    },
  ];

  return { questions, jdKeywords: kws };
}

function evaluateMockAnswer(question, answerText, jdKeywords = []) {
  const text = String(answerText || '').trim();
  const lower = text.toLowerCase();
  const words = text ? text.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;

  if (wordCount === 0) {
    return {
      score: 0,
      technical: 0,
      communication: 0,
      clarity: 0,
      wordCount: 0,
      matchedKeywords: [],
      missingKeywords: (question?.targetKeywords || []).slice(0, 4),
      strengths: [],
      improvements: ['Question was skipped — try giving a structured 60–120 word answer using the STAR method.'],
    };
  }

  const targets = [...new Set([...(question?.targetKeywords || []), ...(jdKeywords || []).slice(0, 5)].filter(Boolean))];
  const matchedKeywords = targets.filter((k) => lower.includes(String(k).toLowerCase()));
  const missingKeywords = targets.filter((k) => !lower.includes(String(k).toLowerCase())).slice(0, 4);

  // Technical & JD relevance (0–100)
  const kwRatio = targets.length ? matchedKeywords.length / targets.length : 0.5;
  let technical = Math.round(35 + kwRatio * 55);
  if (/\b(api|sql|data|test|deploy|pipeline|cloud|metric|design|architecture|model|framework|stakeholder|report|sprint|automation|workflow|dashboard|client|security)\b/i.test(text)) {
    technical += 10;
  }
  technical = Math.min(100, Math.max(15, technical));

  // Communication length & flow (0–100)
  let communication = 30;
  if (wordCount >= 10) communication = 48;
  if (wordCount >= 25) communication = 66;
  if (wordCount >= 45) communication = 82;
  if (wordCount >= 75 && wordCount <= 280) communication = 94;
  if (wordCount > 280) communication = 86;
  const sentences = text.split(/[.!?]+/).filter((s) => s.trim().length > 4).length;
  if (sentences >= 3) communication = Math.min(100, communication + 6);

  // Clarity, STAR structure & quantifiable impact (0–100)
  let clarity = 38;
  if (/\b(first|then|finally|because|therefore|specifically|for example|situation|task|action|result|challenge|solution|outcome|approach)\b/i.test(text)) {
    clarity += 22;
  }
  if (/\b(i built|i led|i designed|i implemented|i reduced|i improved|i automated|i managed|i delivered|we achieved|owned|resolved)\b/i.test(text)) {
    clarity += 18;
  }
  if (/\d+\s*(%|x|hrs?|hours?|days?|weeks?|months?|ms|sec|users?|clients?|records?|k|m|\$|₹)/i.test(text) || /\b\d{1,3}%\b/.test(text)) {
    clarity += 18;
  }
  clarity = Math.min(100, Math.max(15, clarity));

  const score = Math.round(technical * 0.4 + communication * 0.3 + clarity * 0.3);

  const strengths = [];
  const improvements = [];

  if (matchedKeywords.length > 0) {
    strengths.push(`Good JD alignment — mentioned: ${matchedKeywords.slice(0, 4).join(', ')}.`);
  } else {
    improvements.push(`Include relevant role/JD terms${missingKeywords.length ? ` such as: ${missingKeywords.slice(0, 3).join(', ')}` : ''}.`);
  }
  if (wordCount >= 45 && wordCount <= 280) {
    strengths.push(`Well-paced answer length (${wordCount} words).`);
  } else if (wordCount < 45) {
    improvements.push(`Expand your response (currently ${wordCount} words). Aim for 50–150 words with concrete detail.`);
  }
  if (/\d+\s*(%|x|hrs?|hours?|days?|users?|clients?|\$|₹)/i.test(text)) {
    strengths.push('Included measurable metrics/impact — recruiters love quantified outcomes.');
  } else {
    improvements.push('Add at least one measurable result (e.g., "reduced processing time by 30%" or "supported 50+ users").');
  }
  if (/\b(situation|result|outcome|approach|first|then|finally|i built|i led|i implemented|i resolved)\b/i.test(text)) {
    strengths.push('Clear ownership and structured storytelling.');
  } else {
    improvements.push('Structure your answer using STAR (Situation → Task → Action → Result) and speak in first person ("I did...").');
  }

  return {
    score,
    technical,
    communication,
    clarity,
    wordCount,
    matchedKeywords,
    missingKeywords,
    strengths,
    improvements,
  };
}

function evaluateMockSession(questions, answers, jdText = '', role = '') {
  const jdKeywords = pickKeywords(role, jdText, 12);
  const answerMap = new Map((answers || []).map((a) => [Number(a.questionId), String(a.answer || '')]));

  const details = (questions || []).map((q) => {
    const answer = answerMap.get(Number(q.id)) || '';
    const ev = evaluateMockAnswer(q, answer, jdKeywords);
    return {
      questionId: q.id,
      category: q.category,
      prompt: q.prompt,
      tip: q.tip,
      answer,
      ...ev,
    };
  });

  const n = details.length || 1;
  const overallScore = Math.round(details.reduce((s, d) => s + d.score, 0) / n);
  const technicalScore = Math.round(details.reduce((s, d) => s + d.technical, 0) / n);
  const communicationScore = Math.round(details.reduce((s, d) => s + d.communication, 0) / n);
  const clarityScore = Math.round(details.reduce((s, d) => s + d.clarity, 0) / n);

  const verdict = overallScore >= 78
    ? 'Interview Ready'
    : (overallScore >= 58 ? 'Almost Ready' : 'Needs Practice');

  const answeredCount = details.filter((d) => d.wordCount > 0).length;
  const summaryFeedback = verdict === 'Interview Ready'
    ? `Strong performance! You answered ${answeredCount}/${details.length} questions with solid role relevance (${technicalScore}%), communication (${communicationScore}%), and clarity (${clarityScore}%). Keep quantifying impact in live client rounds.`
    : verdict === 'Almost Ready'
      ? `Good foundation across ${answeredCount}/${details.length} questions. Focus on adding tighter JD keywords and measurable STAR metrics to push your score above 78%.`
      : `Completed ${answeredCount}/${details.length} questions. Practice giving structured 50–150 word answers covering concrete tools, actions taken, and quantified outcomes.`;

  return {
    overallScore,
    technicalScore,
    communicationScore,
    clarityScore,
    verdict,
    summaryFeedback,
    details,
  };
}

module.exports = { generateMockQuestions, evaluateMockAnswer, evaluateMockSession };
