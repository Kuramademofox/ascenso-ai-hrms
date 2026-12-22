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
      recruiter: '/recruiter-login.html',
      candidate: '/candidate-login.html',
    };
    const dashMap = {
      admin: '/admin-dashboard.html',
      recruiter: '/recruiter-dashboard.html',
      candidate: '/candidate-dashboard.html',
    };
    try {
      const data = await api('/api/auth/me');
      if (expectedRole && data.user.role !== expectedRole) {
        location.href = dashMap[data.user.role] || '/';
        return null;
      }
      return data;
    } catch {
      location.href = loginMap[expectedRole] || '/candidate-login.html';
      return null;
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
  };
})();
