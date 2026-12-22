'use strict';

const KNOWN_TERMS = [
  'react', 'typescript', 'javascript', 'tailwind css', 'node.js', 'next.js',
  'rest apis', 'graphql', 'state management', 'redux', 'automated testing',
  'jest', 'playwright', 'cypress', 'responsive ui', 'html', 'css',
  'python', 'pytorch', 'transformers', 'nlp', 'fastapi', 'mlops',
  'vector search', 'machine learning', 'sql', 'postgresql', 'redis',
  'microservices', 'aws', 'docker', 'kubernetes', 'terraform', 'ci/cd',
  'figma', 'design systems', 'accessibility', 'usability', 'prototypes',
  'user research', 'wireframing', 'hrms', 'recruitment', 'sourcing',
  'onboarding', 'attendance', 'analytics', 'stakeholder management',
  'git', 'security', 'performance', 'architecture', 'agile', 'communication',
];

function extractKeywords(text) {
  const lower = String(text || '').toLowerCase();
  const found = KNOWN_TERMS.filter((term) => lower.includes(term));
  if (found.length >= 4) return found;

  // Fallback token extraction for custom job descriptions
  const stopWords = new Set([
    'with', 'that', 'this', 'from', 'have', 'will', 'your', 'about', 'team',
    'years', 'year', 'experience', 'role', 'looking', 'seeking', 'strong',
    'skills', 'work', 'build', 'using', 'into', 'across', 'ability', 'good',
  ]);
  const tokens = lower.match(/[a-z][a-z0-9.+#/-]{2,}/g) || [];
  const freq = new Map();
  for (const t of tokens) {
    if (!stopWords.has(t)) freq.set(t, (freq.get(t) || 0) + 1);
  }
  const extra = [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([k]) => k);
  return [...new Set([...found, ...extra])];
}

function analyzeResume(resumeText, jobDescription, yearsExpHint = 0) {
  const text = String(resumeText || '').trim();
  const lower = text.toLowerCase();
  const targets = extractKeywords(jobDescription);
  const effectiveTargets = targets.length ? targets : ['react', 'typescript', 'rest apis', 'git'];

  const matched = effectiveTargets.filter((t) => lower.includes(t));
  const missing = effectiveTargets.filter((t) => !lower.includes(t));

  // 1. Keywords (40)
  const keywordsScore = Math.round((matched.length / effectiveTargets.length) * 40);

  // 2. Sections (25)
  const sections = ['summary', 'experience', 'skills', 'education', 'projects', 'certifications'];
  const foundSections = sections.filter((s) => lower.includes(s));
  const sectionsScore = Math.min(25, Math.round((foundSections.length / 4) * 25));

  // 3. Experience (20)
  const expMatch = lower.match(/\b(\d{1,2})\+?\s*years?/);
  const detectedYears = Math.max(Number(yearsExpHint) || 0, expMatch ? Number(expMatch[1]) : 0);
  let experienceScore = 8;
  if (detectedYears >= 5) experienceScore = 20;
  else if (detectedYears >= 3) experienceScore = 17;
  else if (detectedYears >= 1) experienceScore = 13;

  // 4. Readability & formatting signals (15)
  let readabilityScore = 6;
  if (text.length >= 200) readabilityScore += 3;
  if (/\d+%|\$\d+|₹\d+|\b\d+\s*(users|ms|x|clients|engineers)\b/i.test(text)) readabilityScore += 3;
  if (/[•\-\*]/.test(text) || /\n/.test(text)) readabilityScore += 3;
  readabilityScore = Math.min(15, readabilityScore);

  const totalScore = Math.min(100, keywordsScore + sectionsScore + experienceScore + readabilityScore);

  const suggestions = [];
  if (missing.length > 0) {
    suggestions.push(`Add relevant missing skills naturally in your Experience or Skills section: ${missing.slice(0, 5).join(', ')}.`);
  }
  if (foundSections.length < 4) {
    const needed = ['Summary', 'Experience', 'Skills', 'Education'].filter((s) => !foundSections.includes(s.toLowerCase()));
    suggestions.push(`Include clearly labeled sections: ${needed.join(', ')}.`);
  }
  if (!/\d+%/.test(text)) {
    suggestions.push('Quantify achievements with measurable impact (e.g., "reduced load time by 35%" or "scaled to 50K users").');
  }
  if (suggestions.length === 0) {
    suggestions.push('Strong alignment! Double-check contact info, role-specific metrics, and consistent date formatting.');
  }

  return {
    totalScore,
    breakdown: {
      keywords: { score: keywordsScore, max: 40 },
      sections: { score: sectionsScore, max: 25 },
      experience: { score: experienceScore, max: 20 },
      readability: { score: readabilityScore, max: 15 },
    },
    matchedKeywords: matched,
    missingKeywords: missing,
    suggestions,
  };
}

module.exports = { analyzeResume, extractKeywords };
