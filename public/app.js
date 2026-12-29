window.Ascenso = (function () {
  // Warn immediately if someone double-clicked an HTML file directly (file://) instead of starting Node server
  if (typeof window !== 'undefined' && window.location && window.location.protocol === 'file:') {
    document.addEventListener('DOMContentLoaded', () => {
      const bar = document.createElement('div');
      bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#b42318;color:#fff;padding:12px 18px;font:600 14px/1.4 sans-serif;text-align:center;';
      bar.innerHTML = 'ASCENSO AI requires the local server to run. Double-click <code>start.bat</code> (or run <code>node server.js</code>) and open <strong>http://localhost:3000</strong>.';
      document.body.prepend(bar);
    });
  }

  const LOGO_SVG = `
    <svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="ascGradA" x1="4" y1="4" x2="24" y2="24" gradientUnits="userSpaceOnUse">
          <stop stop-color="#4f46e5"/>
          <stop offset="0.55" stop-color="#7c3aed"/>
          <stop offset="1" stop-color="#ec4899"/>
        </linearGradient>
        <linearGradient id="ascGradB" x1="10" y1="14" x2="18" y2="22" gradientUnits="userSpaceOnUse">
          <stop stop-color="#f97316"/>
          <stop offset="1" stop-color="#f43f5e"/>
        </linearGradient>
      </defs>
      <path d="M14 4L4.5 22h4.2L14 11.4 19.3 22h4.2L14 4z" fill="url(#ascGradA)"/>
      <path d="M10.4 19.2l3.6-5.2 3.6 5.2H10.4z" fill="url(#ascGradB)"/>
      <path d="M21 5l2.2 2.2M21 5h-3M21 5v3" stroke="#06b6d4" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;

  async function api(url, options = {}) {
    const opts = {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    };
    if (opts.body && typeof opts.body !== 'string') {
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function showToast(msg, type = 'info') {
    let el = document.getElementById('globalToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'globalToast';
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = `toast show ${type}`;
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function setAlert(elOrId, msg, type = 'info') {
    const el = typeof elOrId === 'string' ? document.getElementById(elOrId) : elOrId;
    if (!el) return;
    if (!msg) {
      el.className = 'alert';
      el.textContent = '';
      return;
    }
    el.className = `alert alert-${type} show`;
    el.innerHTML = msg;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function statusBadgeClass(status) {
    switch (status) {
      case 'Shortlisted': return 'badge-blue';
      case 'Interview': return 'badge-orange';
      case 'Offered': return 'badge-green';
      case 'Rejected': return 'badge-red';
      case 'Present':
      case 'Completed':
      case 'Open': return 'badge-green';
      case 'Late': return 'badge-amber';
      case 'Closed': return 'badge-slate';
      default: return 'badge-slate';
    }
  }

  function parseUtcDate(iso) {
    if (!iso) return null;
    const raw = String(iso).trim();
    if (!raw) return null;
    const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
    const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
    const d = new Date(hasTz ? normalized : normalized + 'Z');
    return isNaN(d) ? null : d;
  }

  function formatDate(iso) {
    const d = parseUtcDate(iso);
    if (!d) return iso || '—';
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  // America/New_York (EST/EDT) helpers for recruiter submissions (auto-handles US DST, never clashes with IST HRMS)
  function getEstDateKey(iso) {
    const d = iso ? parseUtcDate(iso) : new Date();
    if (!d) return '';
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  }

  function getEstOffsetDateKey(daysOffset = 0) {
    const todayKey = getEstDateKey();
    const dt = new Date(`${todayKey}T12:00:00Z`);
    dt.setUTCDate(dt.getUTCDate() + Number(daysOffset || 0));
    return dt.toISOString().slice(0, 10);
  }

  function formatEstDateTime(iso) {
    const d = parseUtcDate(iso);
    if (!d) return { key: '', date: '—', time: '', tz: 'EST', full: '—' };
    const key = getEstDateKey(d.toISOString());
    const date = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(d);
    const timeParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).formatToParts(d);
    const tz = timeParts.find((p) => p.type === 'timeZoneName')?.value || 'EST';
    const time = timeParts.filter((p) => p.type !== 'timeZoneName').map((p) => p.value).join('').trim() + ' ' + tz;
    return { key, date, time, tz, full: `${date}, ${time}` };
  }

  function formatEstDayHeading(dateKey) {
    if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return 'Unknown Date (EST)';
    const dt = new Date(`${dateKey}T12:00:00Z`);
    const nice = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(dt);
    const todayKey = getEstDateKey();
    const yestKey = getEstOffsetDateKey(-1);
    if (dateKey === todayKey) return `Today (EST) — ${nice}`;
    if (dateKey === yestKey) return `Yesterday (EST) — ${nice}`;
    return `${nice} (EST)`;
  }

  function wirePasswordToggles() {
    document.querySelectorAll('.password-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const input = btn.parentElement.querySelector('input');
        if (!input) return;
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      });
    });
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function requireAuth(expectedRole = null) {
    const loginMap = {
      admin: '/admin-login.html',
      co_admin: '/admin-login.html',
      recruiter: '/recruiter-login.html',
      candidate: '/candidate-login.html',
    };
    const dashMap = {
      admin: '/admin-dashboard.html',
      co_admin: '/admin-dashboard.html',
      recruiter: '/recruiter-dashboard.html',
      candidate: '/candidate-dashboard.html',
    };
    try {
      const data = await api('/api/auth/me');
      const roleAllowed = !expectedRole ||
        data.user.role === expectedRole ||
        data.user.role === 'admin' ||
        data.user.role === 'co_admin';
      if (!roleAllowed) {
        location.href = dashMap[data.user.role] || '/';
        return null;
      }
      return data;
    } catch {
      location.href = loginMap[expectedRole] || '/candidate-login.html';
      return null;
    }
  }

  function generateJdForRole(roleTitle) {
    const t = String(roleTitle || '').trim();
    if (!t) return '';
    const lower = t.toLowerCase();
    const skillProfiles = [
      { match: /react|frontend|front-end|ui engineer/, skills: 'React, TypeScript, JavaScript, Next.js, Tailwind CSS, HTML, CSS, REST APIs, state management, responsive UI, automated testing, Jest, Playwright, Git, performance optimization' },
      { match: /node|backend|back-end|express/, skills: 'Node.js, TypeScript, JavaScript, REST APIs, GraphQL, PostgreSQL, SQL, Redis, microservices, AWS, Docker, CI/CD, security, automated testing, architecture' },
      { match: /full[\s-]?stack|mern|mean/, skills: 'React, Node.js, TypeScript, JavaScript, HTML, CSS, REST APIs, SQL, PostgreSQL, state management, Docker, Git, CI/CD, automated testing, architecture' },
      { match: /java|spring/, skills: 'Java, Spring Boot, microservices, REST APIs, SQL, PostgreSQL, Docker, Kubernetes, CI/CD, AWS, automated testing, Git, architecture, performance' },
      { match: /python|django|flask|fastapi/, skills: 'Python, FastAPI, Django, REST APIs, SQL, PostgreSQL, Docker, AWS, CI/CD, automated testing, Git, security, performance' },
      { match: /ml|machine learning|nlp|ai|data scientist/, skills: 'Python, PyTorch, Transformers, NLP, machine learning, FastAPI, vector search, MLOps, SQL, analytics, AWS, Docker, communication' },
      { match: /data analyst|analytics|bi\b|power bi|tableau/, skills: 'SQL, Python, analytics, dashboards, Excel, reporting, data quality, stakeholder management, communication, agile' },
      { match: /salesforce|crm/, skills: 'Salesforce, Apex, Lightning Web Components, CRM, REST APIs, SQL, automation, analytics, stakeholder management, agile, communication' },
      { match: /devops|sre|cloud|infra/, skills: 'AWS, Docker, Kubernetes, Terraform, CI/CD, Linux, security, monitoring, networking, Python, Git, architecture, performance' },
      { match: /qa|test|sdet|automation/, skills: 'automated testing, Playwright, Cypress, Selenium, Jest, API testing, CI/CD, SQL, Git, performance, agile, communication' },
      { match: /design|ux|ui\/ux|product designer/, skills: 'Figma, design systems, usability, user research, wireframing, prototypes, accessibility, HTML, CSS, stakeholder management, communication' },
      { match: /recruit|talent|hr\b|human resource|people/, skills: 'recruitment, sourcing, onboarding, HRMS, attendance, analytics, stakeholder management, communication, agile, reporting' },
      { match: /marketing|seo|growth|digital/, skills: 'digital marketing, campaign management, SEO, content strategy, analytics, CRM, stakeholder management, social media, reporting, communication' },
      { match: /product manager|pm\b|project manager|scrum/, skills: 'product strategy, agile, stakeholder management, analytics, user research, roadmapping, communication, SQL, execution, reporting' },
    ];
    const hit = skillProfiles.find((p) => p.match.test(lower));
    const skillsLine = hit
      ? hit.skills
      : `${t}, problem solving, technical architecture, stakeholder management, analytics, communication, agile, Git, SQL, quality assurance`;
    return `We are seeking an experienced ${t} with 3+ years of hands-on experience in ${skillsLine}.\n\nKey Responsibilities:\n- Design, deliver, and optimize core initiatives for the ${t} role.\n- Collaborate cross-functionally with engineering, product, and business stakeholders.\n- Maintain high quality standards, clear documentation, and measurable KPIs.`;
  }

  async function copyText(text, label = 'Value') {
    const value = String(text ?? '');
    if (!value || value === '—') {
      showToast(`No ${label.toLowerCase()} to copy.`, 'info');
      return false;
    }
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
      } else {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      showToast(`Copied ${label}!`, 'success');
      return true;
    } catch {
      showToast('Copy failed — please copy manually.', 'error');
      return false;
    }
  }

  function parseJdDetails(rawJd) {
    const text = String(rawJd || '').replace(/\r/g, '').trim();
    if (!text) return { company: '', role: '', location: '', experienceYears: null, workMode: '' };
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

    // 0. Company Name
    let company = '';
    const badCompany = /^(?:us|we|our|you|the\s+role|the\s+job|the\s+position|the\s+company|the\s+team|this\s+role|our\s+team|our\s+company|who\s+we\s+are|job\s+description|description|overview|summary|remote|hybrid|onsite|on-site|full[\s-]?time|part[\s-]?time|contract|confidential|your\s+role|this\s+position|the\s+ideal|the\s+candidate|equal\s+opportunity|key\s+responsibilities|qualifications|requirements|benefits|position|location|department|experience|education)$/i;
    const cleanCompany = (raw) => {
      const c = String(raw || '').split(/\r?\n|\s*[|]\s*|\s+[—–]\s+|\s+is\s+|\s*[,.;:]\s*/)[0].replace(/^[@\-\s]+|[\s:.,;\-!]+$/g, '').trim().slice(0, 64);
      if (!c || c.length < 2 || badCompany.test(c)) return '';
      if (/[<>\/\\]/.test(c)) return '';
      if (/^(?:level|positions?|entry|senior|junior|mid|staff|principal|lead|about|the|this|our|your|a|an|for|in|at|with|to|and|or)\b/i.test(c)) return '';
      if (c.split(/\s+/).length > 5) return '';
      return c;
    };
    const compLabel = text.match(/^(?:company(?:\s*name)?|client(?:\s*name)?|employer|organization|organisation|hiring\s+company|firm)\s*[:\-–]\s*(.+)$/im);
    if (compLabel) company = cleanCompany(compLabel[1]);
    if (!company) {
      const aboutMatch = text.match(/^about[ \t]+([A-Za-z][A-Za-z0-9&.,'\- \t]{1,55}?)(?=[ \t]*[:\n]|$)/gim);
      if (aboutMatch) {
        for (const m of aboutMatch) {
          const cand = cleanCompany(m.replace(/^about[ \t]+/i, ''));
          if (cand) { company = cand; break; }
        }
      }
    }
    if (!company) {
      const isAction = text.match(/(?:^|\n|\.[ \t]+)([A-Z][A-Za-z0-9&.'\-]+(?:[ \t]+[A-Z][A-Za-z0-9&.'\-]+){0,3})[ \t]+is[ \t]+(?:building|creating|transforming|reimagining|developing|pioneering|powering|seeking|hiring|looking[ \t]+for|recruiting|revolutionizing|a[ \t]+leading|an[ \t]+established|one[ \t]+of|the[ \t]+)/);
      if (isAction) company = cleanCompany(isAction[1]);
    }
    if (!company) {
      const roleAt = text.match(/(?:^|\n)[^\n]{3,80}[ \t]+at[ \t]+([A-Z][A-Za-z0-9&.'\-]+(?:[ \t]+[A-Z][A-Za-z0-9&.'\-]+){0,3})(?=[ \t]*[|\-–—\n,!.]|$)/);
      if (roleAt) company = cleanCompany(roleAt[1]);
    }
    if (!company) {
      const atWe = text.match(/(?:^|\n)[ \t]*(?:at|join)[ \t]+([A-Z][A-Za-z0-9&.'\-]+(?:[ \t]+[A-Z][A-Za-z0-9&.'\-]+){0,3})[ \t]*,?[ \t]+(?:we|you[ \t]+will|our|as[ \t]+a)/i);
      if (atWe) company = cleanCompany(atWe[1]);
    }

    // 1. Role / Job Title
    const ROLE_NOUN = /\b(?:engineer|analyst|developer|architect|manager|specialist|coordinator|technician|consultant|director|scientist|designer|recruiter|associate|administrator|admin|officer|lead|intern|vp|executive|accountant|auditor|counsel|nurse|therapist|representative|operator|strategist|planner|buyer|tester|sdet|devops|sre|programmer)\b/i;
    const cleanRole = (raw) => {
      let r = String(raw || '').split(/\r?\n|\s*[|]\s*|\s+[—–]\s+|\s+-\s+(?:remote|hybrid|onsite|full[\s-]?time)|\s+at\s+[A-Z]/i)[0];
      r = r.replace(/^(?:an?\s+)?(?:(?:experienced|skilled|motivated|talented|passionate|collaborative|driven|dedicated|results-oriented|detail-oriented|analytical|dynamic|strong|creative|self-motivated)\s+|and\s+)+/i, '');
      r = r.replace(/[:;,\s.!]+$/, '').trim().slice(0, 80);
      if (!r || r.length < 3) return '';
      if (/^(?:who\s+we\s+are|about\s+us|job\s+description|description|summary|overview|for\s+this\s+role|this\s+role|our\s+team|team\s+members|individuals|candidates?)\b/i.test(r)) return '';
      return r;
    };
    let role = '';
    const roleLabel = text.match(/^(?:job\s*title|role\s*title|title|position|role|designation|opening(?:\s+for)?)\s*[:\-–]\s*(.+)$/im);
    if (roleLabel) {
      role = cleanRole(roleLabel[1]);
    }
    if (!role) {
      const asA = text.match(/(?:^|\n|\.[ \t]+)As[ \t]+an?[ \t]+([A-Z][A-Za-z0-9/&()+\- \t]{2,60}?)(?=[ \t]*[,.\n]|$)/);
      if (asA && ROLE_NOUN.test(asA[1])) role = cleanRole(asA[1]);
    }
    if (!role) {
      const thePlays = text.match(/(?:^|\n)[ \t]*The[ \t]+([A-Z][A-Za-z0-9/&()+\- \t]{2,60}?)[ \t]+(?:plays[ \t]+a|is[ \t]+responsible|will[ \t]+(?:lead|build|manage|own|support|design|work))/);
      if (thePlays && ROLE_NOUN.test(thePlays[1])) role = cleanRole(thePlays[1]);
    }
    if (!role) {
      const seeking = text.match(/(?:seeking|hiring|looking[ \t]+for)[ \t]+an?[ \t]+([A-Za-z][A-Za-z0-9/&().,+\- \t]{2,72}?)(?=[ \t]+(?:with|who|to[ \t]+|for[ \t]+our|in[ \t]+[A-Z]|based[ \t]+in|at[ \t]+[A-Z])\b|[.\n;]|$)/i);
      if (seeking && ROLE_NOUN.test(seeking[1])) role = cleanRole(seeking[1]);
    }
    if (!role && lines.length && lines[0].length >= 3 && lines[0].length <= 68 && !/[.!]$/.test(lines[0]) && ROLE_NOUN.test(lines[0])) {
      role = cleanRole(lines[0]);
    }

    // 2. Location
    let location = '';
    const locLabel = text.match(/^(?:job\s*location|work\s*location|office\s*location|location|city|based\s+in)\s*[:\-–]\s*(.+)$/im);
    if (locLabel) {
      location = locLabel[1].trim().split(/\r?\n/)[0].trim().slice(0, 90);
    }
    if (!location) {
      const hybridIn = text.match(/\b(?:hybrid|on[\s-]?site|in[\s-]?person|based)[ \t]+in[ \t]+([A-Z][a-z]+(?:[ \t]+[A-Z][a-z]+)?,[ \t]*(?:[A-Z]{2}|[A-Z][a-z]+))/);
      if (hybridIn) location = hybridIn[1].trim();
    }
    if (!location) {
      const usCityState = text.match(/\b([A-Z][a-z]+(?:[ \t]+[A-Z][a-z]+)?,[ \t]*(?:AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)(?:[ \t]+\d{5})?)\b(?![ \t]+(?:Reinsurance|Insurance|Corp|Inc|LLC|Group|Bank))/);
      if (usCityState) location = usCityState[1].trim();
    }
    if (!location) {
      const knownLoc = text.match(/\b(Hyderabad|Bengaluru|Bangalore|Mumbai|Pune|Chennai|New[ \t]+Delhi|Delhi|Noida|Gurugram|Gurgaon|Kolkata|Ahmedabad|Austin|Dallas|Houston|Chicago|Atlanta|Seattle|Boston|Denver|New[ \t]+York|San[ \t]+Francisco|San[ \t]+Jose|Charlotte|Phoenix|Washington[ \t]*,?[ \t]*D\.?C\.?|Remote)\b/i);
      if (knownLoc) location = knownLoc[1].trim();
    }

    // 3. Experience (Years)
    let experienceYears = null;
    const expLabel = text.match(/^(?:experience|required\s+experience|years\s+of\s+experience|exp)\s*[:\-–]\s*([^\n]+)/im);
    const expSource = expLabel ? expLabel[1] : text;
    const expMatches = [...expSource.matchAll(/(?:minimum|min\.?|at[ \t]+least)?[ \t]*(\d{1,2}(?:\.\d)?)[ \t]*(?:\+|plus|[ \t]*(?:-|–|to)[ \t]*\d{1,2}(?:\.\d)?)?[ \t]*(?:years?|yrs?)(?:[ \t]+of)?(?:[ \t]+(?:relevant|hands-on|total|work|professional|industry|related|direct|prior|experience|in|software|data|analytics|engineering))*/gi)];
    for (const m of expMatches) {
      const tail = expSource.slice(m.index, m.index + m[0].length + 28).toLowerCase();
      if (/business|founded|ago|serving|history|healthcare\s+experience/.test(tail) && !expLabel) continue;
      if (!/experience|exp|minimum|min\.|required|qualifications/.test(tail) && !expLabel && !/\+/.test(m[0]) && !/[-–]|to/.test(m[0])) continue;
      const n = parseFloat(m[1]);
      if (Number.isFinite(n) && n >= 0 && n <= 25) { experienceYears = n; break; }
    }

    // 4. Work Mode
    let workMode = '';
    if (/\b(remote|work[ \t]*from[ \t]*home|wfh)\b/i.test(text)) workMode = 'Remote';
    else if (/\bhybrid\b/i.test(text)) workMode = 'Hybrid';
    else if (/\b(on[\s-]?site|in[\s-]?person|in[\s-]?office)\b/i.test(text)) workMode = 'Onsite';

    return { company, role, location, experienceYears, workMode };
  }

  const EXP_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function calcClientDuration(sm, sy, em, ey, isPresent) {
    const si = EXP_MONTHS.indexOf(sm);
    const sYear = parseInt(sy, 10);
    if (si === -1 || !sYear || sYear < 1950 || sYear > 2100) return '';
    let ei, eYear;
    if (isPresent) {
      const now = new Date();
      ei = now.getMonth();
      eYear = now.getFullYear();
    } else {
      ei = EXP_MONTHS.indexOf(em);
      eYear = parseInt(ey, 10);
      if (ei === -1 || !eYear || eYear < 1950 || eYear > 2100) return '';
    }
    const totalMonths = (eYear - sYear) * 12 + (ei - si) + 1;
    if (totalMonths <= 0) return 'Invalid dates';
    const yrs = Math.floor(totalMonths / 12);
    const mos = totalMonths % 12;
    if (yrs > 0 && mos > 0) return `${yrs} yr${yrs === 1 ? '' : 's'} ${mos} mo${mos === 1 ? '' : 's'}`;
    if (yrs > 0) return `${yrs} yr${yrs === 1 ? '' : 's'}`;
    return `${mos} mo${mos === 1 ? '' : 's'}`;
  }

  function parseClientExps(raw) {
    const text = String(raw || '').replace(/\r/g, '').trim();
    if (!text) return [];
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const out = [];
    for (const line of lines) {
      // Matches: "Client 1: Google (Company: TCS) | Jan 2020 – Dec 2024 (5 yrs)" or "Client 1: Google | Jan 2020 - Present"
      const m = line.match(/^(?:Client\s*\d+\s*:\s*)?([^|]+?)\s*\|\s*([A-Za-z]{3})\s+(\d{4})\s*(?:[-–—]|to)\s*(Present|([A-Za-z]{3})\s+(\d{4}))/i);
      if (m) {
        let clientPart = m[1].trim();
        let company = '';
        const compMatch = clientPart.match(/^(.*?)\s*\(\s*Company\s*:\s*([^)]+?)\s*\)\s*$/i);
        if (compMatch) {
          clientPart = compMatch[1].trim();
          company = compMatch[2].trim();
        }
        const isPresent = /^present$/i.test(m[4]);
        const smNorm = EXP_MONTHS.find((x) => x.toLowerCase() === m[2].toLowerCase()) || 'Jan';
        const emNorm = !isPresent && m[5] ? (EXP_MONTHS.find((x) => x.toLowerCase() === m[5].toLowerCase()) || 'Dec') : 'Dec';
        out.push({
          client: clientPart,
          company,
          startMonth: smNorm,
          startYear: m[3],
          endMonth: isPresent ? '' : emNorm,
          endYear: isPresent ? '' : m[6],
          isPresent,
        });
      } else {
        // Legacy free-text line: keep it safely without data loss
        out.push({
          client: line.replace(/^Client\s*\d+\s*:\s*/i, ''),
          company: '',
          startMonth: 'Jan',
          startYear: '',
          endMonth: 'Dec',
          endYear: '',
          isPresent: false,
        });
      }
    }
    return out;
  }

  function formatClientExps(rows) {
    const cleaned = (rows || []).filter((r) => String(r.client || '').trim() || String(r.company || '').trim());
    return cleaned.map((r, idx) => {
      const clientName = String(r.client || '').trim();
      const compName = String(r.company || '').trim();
      const head = clientName
        ? (compName ? `${clientName} (Company: ${compName})` : clientName)
        : `(Company: ${compName})`;
      const dur = calcClientDuration(r.startMonth, r.startYear, r.endMonth, r.endYear, r.isPresent);
      const hasStart = r.startMonth && /^\d{4}$/.test(String(r.startYear || '').trim());
      const hasEnd = r.isPresent || (r.endMonth && /^\d{4}$/.test(String(r.endYear || '').trim()));
      if (hasStart && hasEnd) {
        const endPart = r.isPresent ? 'Present' : `${r.endMonth} ${String(r.endYear).trim()}`;
        const durPart = dur && dur !== 'Invalid dates' ? ` (${dur})` : '';
        return `Client ${idx + 1}: ${head} | ${r.startMonth} ${String(r.startYear).trim()} – ${endPart}${durPart}`;
      }
      return `Client ${idx + 1}: ${head}`;
    }).join('\n');
  }

  function mountClientExpBuilder(containerOrId, initialText = '', options = {}) {
    const root = typeof containerOrId === 'string' ? document.getElementById(containerOrId) : containerOrId;
    if (!root) return { getValue: () => '', setValue: () => {}, setReadOnly: () => {} };

    let readOnly = Boolean(options.readOnly);
    let rows = parseClientExps(initialText);
    if (!rows.length && !readOnly) {
      rows = [{ client: '', company: '', startMonth: 'Jan', startYear: '', endMonth: 'Dec', endYear: '', isPresent: false }];
    }

    function monthOptions(sel) {
      return EXP_MONTHS.map((m) => `<option value="${m}" ${m === sel ? 'selected' : ''}>${m}</option>`).join('');
    }

    function render() {
      if (!rows.length && readOnly) {
        root.innerHTML = `<div style="font-size:0.82rem;color:var(--text-muted);padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:#f8fafc;">— No client experience recorded —</div>`;
        return;
      }
      const listHtml = rows.map((r, idx) => {
        const dur = calcClientDuration(r.startMonth, r.startYear, r.endMonth, r.endYear, r.isPresent);
        const disAttr = readOnly ? 'disabled style="background:#f1f5f9;color:var(--indigo-950);cursor:not-allowed;"' : '';
        const roAttr = readOnly ? 'readonly style="background:#f1f5f9;color:var(--indigo-950);cursor:not-allowed;"' : '';
        return `
          <div class="exp-builder-row" data-idx="${idx}">
            <div class="exp-row-head">
              <span class="badge badge-blue">Client ${idx + 1}</span>
              <span class="exp-dur-badge">${dur ? escapeHtml(dur) : 'Select dates'}</span>
              ${(!readOnly && rows.length > 1) ? `<button type="button" class="copy-mini-btn exp-remove-btn" data-idx="${idx}" style="color:#b42318;border-color:#fecdd3;">Remove</button>` : ''}
            </div>
            <div class="exp-row-grid">
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" style="font-size:0.72rem;">Client Name</label>
                <input type="text" class="form-input exp-client" data-idx="${idx}" value="${escapeHtml(r.client)}" ${roAttr} placeholder="e.g., Google / Infosys" />
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" style="font-size:0.72rem;">Company Name</label>
                <input type="text" class="form-input exp-company" data-idx="${idx}" value="${escapeHtml(r.company || '')}" ${roAttr} placeholder="e.g., TCS / Wipro / Direct" />
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" style="font-size:0.72rem;">Start (Month / Year)</label>
                <div style="display:flex;gap:6px;">
                  <select class="form-select exp-sm" data-idx="${idx}" ${disAttr} style="flex:1;min-width:68px;padding:8px 6px;${readOnly ? 'background:#f1f5f9;' : ''}">${monthOptions(r.startMonth || 'Jan')}</select>
                  <input type="number" class="form-input exp-sy" data-idx="${idx}" value="${escapeHtml(r.startYear)}" ${roAttr} min="1950" max="2100" placeholder="YYYY" style="flex:1;min-width:72px;padding:8px 8px;${readOnly ? 'background:#f1f5f9;' : ''}" />
                </div>
              </div>
              <div class="form-group" style="margin-bottom:0;">
                <label class="form-label" style="font-size:0.72rem;display:flex;justify-content:space-between;align-items:center;">
                  <span>End (Month / Year)</span>
                  <label style="display:inline-flex;align-items:center;gap:4px;font-weight:600;color:var(--text-secondary);cursor:${readOnly ? 'not-allowed' : 'pointer'};">
                    <input type="checkbox" class="exp-present" data-idx="${idx}" ${r.isPresent ? 'checked' : ''} ${readOnly ? 'disabled' : ''} /> Present
                  </label>
                </label>
                <div style="display:flex;gap:6px;">
                  <select class="form-select exp-em" data-idx="${idx}" ${(readOnly || r.isPresent) ? 'disabled' : ''} style="flex:1;min-width:68px;padding:8px 6px;${(readOnly || r.isPresent) ? 'background:#f1f5f9;' : ''}">${monthOptions(r.endMonth || 'Dec')}</select>
                  <input type="number" class="form-input exp-ey" data-idx="${idx}" value="${escapeHtml(r.isPresent ? '' : r.endYear)}" ${(readOnly || r.isPresent) ? 'disabled' : ''} min="1950" max="2100" placeholder="${r.isPresent ? 'Now' : 'YYYY'}" style="flex:1;min-width:72px;padding:8px 8px;${(readOnly || r.isPresent) ? 'background:#f1f5f9;' : ''}" />
                </div>
              </div>
            </div>
          </div>`;
      }).join('');

      root.innerHTML = `<div class="exp-builder-list">${listHtml}</div>${readOnly ? '' : '<button type="button" class="btn btn-outline-dark btn-sm exp-add-btn" style="margin-top:8px;">+ Add Client Experience</button>'}`;

      const updateBadge = (idx) => {
        const card = root.querySelector(`.exp-builder-row[data-idx="${idx}"]`);
        const b = card?.querySelector('.exp-dur-badge');
        if (!b || !rows[idx]) return;
        const d = calcClientDuration(rows[idx].startMonth, rows[idx].startYear, rows[idx].endMonth, rows[idx].endYear, rows[idx].isPresent);
        b.textContent = d || 'Select dates';
      };

      root.querySelectorAll('.exp-client').forEach((el) => el.addEventListener('input', () => { rows[Number(el.dataset.idx)].client = el.value; }));
      root.querySelectorAll('.exp-company').forEach((el) => el.addEventListener('input', () => { rows[Number(el.dataset.idx)].company = el.value; }));
      root.querySelectorAll('.exp-sm').forEach((el) => el.addEventListener('change', () => { const i = Number(el.dataset.idx); rows[i].startMonth = el.value; updateBadge(i); }));
      root.querySelectorAll('.exp-sy').forEach((el) => el.addEventListener('input', () => { const i = Number(el.dataset.idx); rows[i].startYear = el.value; updateBadge(i); }));
      root.querySelectorAll('.exp-em').forEach((el) => el.addEventListener('change', () => { const i = Number(el.dataset.idx); rows[i].endMonth = el.value; updateBadge(i); }));
      root.querySelectorAll('.exp-ey').forEach((el) => el.addEventListener('input', () => { const i = Number(el.dataset.idx); rows[i].endYear = el.value; updateBadge(i); }));
      root.querySelectorAll('.exp-present').forEach((el) => el.addEventListener('change', () => {
        const i = Number(el.dataset.idx);
        rows[i].isPresent = el.checked;
        render();
      }));
      root.querySelectorAll('.exp-remove-btn').forEach((el) => el.addEventListener('click', () => {
        rows.splice(Number(el.dataset.idx), 1);
        render();
      }));
      root.querySelector('.exp-add-btn')?.addEventListener('click', () => {
        rows.push({ client: '', company: '', startMonth: 'Jan', startYear: '', endMonth: 'Dec', endYear: '', isPresent: false });
        render();
      });
    }

    render();
    return {
      getValue: () => formatClientExps(rows),
      setValue: (text) => {
        rows = parseClientExps(text);
        if (!rows.length && !readOnly) {
          rows = [{ client: '', company: '', startMonth: 'Jan', startYear: '', endMonth: 'Dec', endYear: '', isPresent: false }];
        }
        render();
      },
      setReadOnly: (nextRo) => {
        readOnly = Boolean(nextRo);
        if (!rows.length && !readOnly) {
          rows = [{ client: '', company: '', startMonth: 'Jan', startYear: '', endMonth: 'Dec', endYear: '', isPresent: false }];
        }
        render();
      },
    };
  }

  function applyTheme(name) {
    const t = name === 'mila' ? 'mila' : 'vibrant';
    if (t === 'vibrant') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', 'mila');
    try { localStorage.setItem('ascenso_theme', t); } catch {}
    document.querySelectorAll('.theme-chip').forEach((b) => {
      b.classList.toggle('active', b.dataset.themePick === t);
    });
  }

  function mountThemeSwitcher(targetContainer) {
    if (!targetContainer || targetContainer.querySelector('.theme-switcher')) return;
    const saved = (() => { try { return localStorage.getItem('ascenso_theme') === 'mila' ? 'mila' : 'vibrant'; } catch { return 'vibrant'; } })();
    const bar = document.createElement('div');
    bar.className = 'theme-switcher';
    bar.innerHTML = `
      <button type="button" class="theme-chip" data-theme-pick="vibrant" title="Vibrant Dashboard (Image 1)"><span class="theme-dot" style="background:linear-gradient(135deg,#581c87,#ec4899);"></span>Vibrant</button>
      <button type="button" class="theme-chip" data-theme-pick="mila" title="Mila Editorial (Image 2)"><span class="theme-dot" style="background:linear-gradient(135deg,#b82c6f,#f45b3e);"></span>Mila</button>
    `;
    targetContainer.prepend(bar);
    bar.querySelectorAll('.theme-chip').forEach((btn) => {
      btn.addEventListener('click', () => applyTheme(btn.dataset.themePick));
    });
    applyTheme(saved);
  }

  // Apply persisted theme immediately on script load (defaults to Vibrant — auto-migrates old cream/mono)
  try { applyTheme(localStorage.getItem('ascenso_theme') === 'mila' ? 'mila' : 'vibrant'); } catch {}

  function initSlidingMenu() {
    const shell = document.querySelector('.admin-shell.drawer-shell');
    if (!shell) return;
    const sidebar = shell.querySelector('.sidebar');
    const toggleBtn = document.getElementById('menuToggleBtn');
    const closeBtn = document.getElementById('drawerCloseBtn');
    const backdrop = document.getElementById('drawerBackdrop');
    mountThemeSwitcher(shell.querySelector('.sidebar-bottom'));

    // Create invisible left-edge hover trigger strip on desktop
    let edgeZone = shell.querySelector('.nav-hover-zone');
    if (!edgeZone) {
      edgeZone = document.createElement('div');
      edgeZone.className = 'nav-hover-zone';
      edgeZone.setAttribute('aria-hidden', 'true');
      shell.prepend(edgeZone);
    }

    const isDesktop = () => window.innerWidth > 960;
    let pinned = false;
    let hideTimer = null;
    const clearHide = () => { if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; } };
    const setOpen = (open) => shell.classList.toggle('menu-open', Boolean(open));
    const scheduleClose = () => {
      if (pinned || !isDesktop()) return;
      clearHide();
      hideTimer = setTimeout(() => setOpen(false), 260);
    };

    // Start tucked away so the workspace gets 100% full width (NOT stuck to the left side!)
    setOpen(false);

    // Pop open smoothly when dragging/hovering cursor near the left edge, toggle button, or sidebar itself
    [edgeZone, toggleBtn, sidebar].forEach((el) => {
      if (!el) return;
      el.addEventListener('pointerenter', () => {
        if (!isDesktop()) return;
        clearHide();
        setOpen(true);
      });
      el.addEventListener('pointerleave', scheduleClose);
    });

    // Click button toggles pinned open/closed (works on both desktop & mobile)
    toggleBtn?.addEventListener('click', () => {
      clearHide();
      const next = !shell.classList.contains('menu-open');
      pinned = next;
      setOpen(next);
    });
    closeBtn?.addEventListener('click', () => {
      clearHide();
      pinned = false;
      setOpen(false);
    });
    backdrop?.addEventListener('click', () => {
      clearHide();
      pinned = false;
      setOpen(false);
    });

    shell.querySelectorAll('.side-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const titleEl = document.getElementById('drawerTopTitle');
        if (titleEl) {
          const clean = (btn.dataset.label || btn.textContent || '').replace(/\s+\d+$/, '').trim();
          titleEl.textContent = clean;
        }
        if (!isDesktop() || !pinned) {
          clearHide();
          pinned = false;
          setOpen(false);
        }
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && shell.classList.contains('menu-open')) {
        clearHide();
        pinned = false;
        setOpen(false);
      }
    });
  }

  function formatIstAndEst(iso) {
    const d = parseUtcDate(iso);
    if (!d) return '—';
    const ist = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: true,
    }).format(d) + ' IST';
    const est = formatEstDateTime(d.toISOString());
    return `${escapeHtml(ist)}<div style="font-size:0.68rem;color:var(--text-muted);margin-top:2px;">${escapeHtml(est.date)}, ${escapeHtml(est.time)}</div>`;
  }

  function istDateTimeToEstLabel(workDate, istTimeStr) {
    if (!workDate || !istTimeStr) return '';
    const m = String(istTimeStr).trim().match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (!m) return '';
    let hh = Number(m[1]);
    const mm = m[2];
    const ap = m[3].toUpperCase();
    if (ap === 'PM' && hh < 12) hh += 12;
    if (ap === 'AM' && hh === 12) hh = 0;
    const d = new Date(`${workDate}T${String(hh).padStart(2, '0')}:${mm}:00+05:30`);
    if (isNaN(d)) return '';
    const est = formatEstDateTime(d.toISOString());
    return `${est.date}, ${est.time}`;
  }

  function mountDualClocks(targetId = 'topbarDualClock') {
    const el = document.getElementById(targetId);
    if (!el) return;
    const tick = () => {
      const now = new Date();
      const ist = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit', minute: '2-digit', hour12: true,
      }).format(now).toUpperCase();
      const estParts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        hour: '2-digit', minute: '2-digit', hour12: true, timeZoneName: 'short',
      }).formatToParts(now);
      const tz = estParts.find((p) => p.type === 'timeZoneName')?.value || 'EST';
      const est = estParts.filter((p) => p.type !== 'timeZoneName').map((p) => p.value).join('').trim().toUpperCase();
      el.innerHTML = `<span class="tz-item"><strong>IST</strong> ${escapeHtml(ist)}</span><span class="tz-sep">|</span><span class="tz-item"><strong>${escapeHtml(tz)}</strong> ${escapeHtml(est)}</span>`;
    };
    tick();
    setInterval(tick, 15000);
  }

  function mountAnimatedSearch(inputId, wordId, placeholderWrapId, words, triggerBtnId) {
    const input = document.getElementById(inputId);
    const wordEl = document.getElementById(wordId);
    const phWrap = document.getElementById(placeholderWrapId);
    const triggerBtn = triggerBtnId ? document.getElementById(triggerBtnId) : null;
    if (!input || !wordEl || !phWrap || !Array.isArray(words) || !words.length) return;

    const syncVisibility = () => {
      const hasVal = input.value.trim().length > 0;
      const focused = document.activeElement === input;
      phWrap.classList.toggle('hidden', hasVal || focused);
    };
    input.addEventListener('input', syncVisibility);
    input.addEventListener('focus', syncVisibility);
    input.addEventListener('blur', syncVisibility);
    if (triggerBtn) {
      triggerBtn.addEventListener('click', () => {
        input.focus();
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }

    let currentIdx = Math.floor(Math.random() * words.length);
    wordEl.textContent = words[currentIdx];
    syncVisibility();

    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    setInterval(() => {
      if (input.value.trim().length > 0 || document.activeElement === input) return;
      let nextIdx = Math.floor(Math.random() * words.length);
      if (words.length > 1 && nextIdx === currentIdx) {
        nextIdx = (currentIdx + 1) % words.length;
      }
      currentIdx = nextIdx;
      wordEl.classList.add('out');
      setTimeout(() => {
        wordEl.classList.remove('out');
        wordEl.classList.add('in-start');
        wordEl.textContent = words[currentIdx];
        void wordEl.offsetWidth;
        wordEl.classList.remove('in-start');
      }, 240);
    }, 1750);
  }

  return {
    LOGO_SVG,
    api,
    showToast,
    setAlert,
    escapeHtml,
    statusBadgeClass,
    formatDate,
    parseUtcDate,
    getEstDateKey,
    getEstOffsetDateKey,
    formatEstDateTime,
    formatEstDayHeading,
    formatIstAndEst,
    istDateTimeToEstLabel,
    mountDualClocks,
    mountAnimatedSearch,
    wirePasswordToggles,
    readFileAsBase64,
    requireAuth,
    generateJdForRole,
    parseJdDetails,
    calcClientDuration,
    parseClientExps,
    formatClientExps,
    mountClientExpBuilder,
    copyText,
    initSlidingMenu,
  };
})();
