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

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
    if (isNaN(d)) return iso;
    return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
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

  return {
    LOGO_SVG,
    api,
    showToast,
    setAlert,
    escapeHtml,
    statusBadgeClass,
    formatDate,
    wirePasswordToggles,
    readFileAsBase64,
    requireAuth,
    generateJdForRole,
    copyText,
  };
})();
