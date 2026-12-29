/* Clean, glitch-free dashboard panel for AI Mock Interviews — launches dedicated full-screen /ai-interview.html Studio */
(function () {
  'use strict';

  function esc(s) {
    return window.Ascenso
      ? window.Ascenso.escapeHtml(s)
      : String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function badgeClass(v) {
    if (v === 'Strong Hire' || v === 'Interview Ready') return 'badge-green';
    if (v === 'Almost Ready') return 'badge-amber';
    if (v === 'Assigned' || v === 'Pending') return 'badge-blue';
    return 'badge-red';
  }

  function engineLabel(v) {
    const s = String(v || '').trim();
    if (!s || /gemini/i.test(s)) return 'Ascenso AI';
    if (s === 'classic-qa') return 'Classic Q&A';
    return s;
  }

  function studioUrl(id, token, extra = '') {
    const t = token ? `&t=${encodeURIComponent(token)}` : '';
    return `/ai-interview.html?id=${id}${t}${extra}`;
  }

  function copyLink(id, token) {
    const url = `${location.origin}${studioUrl(id, token)}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(() => window.Ascenso.showToast('Direct interview link copied (no login needed)!', 'success')).catch(() => prompt('Copy link:', url));
    } else {
      prompt('Copy link:', url);
    }
  }

  function mount(container, opts = {}) {
    if (!container) return;
    const mode = opts.mode || 'candidate'; // 'admin' | 'recruiter' | 'candidate'
    const state = {
      liveEnabled: false,
      personas: [
        { id: 'Aoede', label: 'Aria (Warm Female)' },
        { id: 'Kore', label: 'Meera (Calm HR Female)' },
        { id: 'Puck', label: 'Arjun (Friendly Tech Lead)' },
        { id: 'Charon', label: 'Vikram (Executive Panelist)' },
      ],
      history: [],
    };

    function buildPickerOptions() {
      const apps = typeof opts.getApplications === 'function' ? (opts.getApplications() || []) : [];
      const cands = typeof opts.getAssignedCandidates === 'function' ? (opts.getAssignedCandidates() || []) : [];
      const out = ['<option value="">— Enter Candidate &amp; Role Manually —</option>'];
      if (cands.length) {
        out.push('<optgroup label="Candidates">');
        cands.forEach((c) => {
          const t = String(c.job_titles || '').split(',')[0].trim();
          out.push(`<option value="cand:${c.id}">${esc(c.full_name)} (${esc(c.email)})${t ? ' — ' + esc(t) : ''}</option>`);
        });
        out.push('</optgroup>');
      }
      if (apps.length) {
        out.push('<optgroup label="Applications / Submissions">');
        apps.slice(0, 80).forEach((a) => {
          out.push(`<option value="app:${a.id}">${esc(a.full_name)} — ${esc(a.job_title || a.custom_role || 'Role')}${a.current_company ? ' @ ' + esc(a.current_company) : ''}</option>`);
        });
        out.push('</optgroup>');
      }
      return out.join('');
    }

    async function loadAll() {
      try {
        const [cfg, hist] = await Promise.all([
          window.Ascenso.api('/api/mock-interview/config'),
          window.Ascenso.api('/api/mock-interview/history'),
        ]);
        state.liveEnabled = Boolean(cfg.liveEnabled);
        if (Array.isArray(cfg.personas) && cfg.personas.length) state.personas = cfg.personas;
        state.history = hist.interviews || [];
        renderStatsAndTables();
      } catch (err) {
        const b = container.querySelector('#aiHistBody');
        if (b) b.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:20px;">${esc(err.message)}</td></tr>`;
      }
    }

    function renderStatsAndTables() {
      const assigned = state.history.filter((m) => m.status === 'Assigned');
      const completed = state.history.filter((m) => m.status !== 'Assigned');
      const avgScore = completed.length
        ? Math.round(completed.reduce((s, m) => s + Number(m.overall_score || 0), 0) / completed.length)
        : 0;

      const s1 = container.querySelector('#aiKpiPending');
      const s2 = container.querySelector('#aiKpiDone');
      const s3 = container.querySelector('#aiKpiAvg');
      const eng = container.querySelector('#aiEngBadge');
      if (s1) s1.textContent = assigned.length;
      if (s2) s2.textContent = completed.length;
      if (s3) s3.textContent = completed.length ? `${avgScore}%` : '—';
      if (eng) {
        if (state.liveEnabled) {
          eng.style.display = 'none';
        } else {
          eng.style.display = '';
          eng.className = 'badge badge-amber';
          eng.textContent = 'Classic Mode';
        }
      }

      const pendingBox = container.querySelector('#aiPendingCards');
      if (pendingBox) {
        if (!assigned.length) {
          pendingBox.innerHTML = '';
        } else {
          pendingBox.innerHTML = `
            <div style="margin-bottom:20px;">
              <h3 style="color:var(--indigo-950);margin:0 0 10px;font-size:1.05rem;">Pending Live Interviews (${assigned.length})</h3>
              <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:14px;">
                ${assigned.map((m) => `
                  <div class="card" style="padding:18px;border-left:4px solid #06b6d4;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                      <span class="badge badge-blue">${esc(m.round_type || 'Screening')}</span>
                      ${m.due_date ? `<span style="font-size:0.72rem;color:var(--text-muted);">Due ${esc(m.due_date)}</span>` : ''}
                    </div>
                    <strong style="color:var(--indigo-950);font-size:0.98rem;display:block;">${esc(m.job_role)}</strong>
                    <div style="font-size:0.8rem;color:var(--text-secondary);margin:3px 0 12px;">${esc(m.candidate_name)}${m.company_name ? ' &middot; ' + esc(m.company_name) : ''}</div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                      <a href="${studioUrl(m.id, m.invite_token)}" class="btn btn-orange btn-sm">Open Studio &rarr;</a>
                      ${mode !== 'candidate' ? `<button type="button" class="btn btn-outline-dark btn-sm ai-copy-btn" data-id="${m.id}" data-token="${esc(m.invite_token || '')}">Copy Link</button>` : ''}
                    </div>
                  </div>
                `).join('')}
              </div>
            </div>
          `;
          pendingBox.querySelectorAll('.ai-copy-btn').forEach((b) => b.addEventListener('click', () => copyLink(b.dataset.id, b.dataset.token)));
        }
      }

      const body = container.querySelector('#aiHistBody');
      if (!body) return;
      if (!state.history.length) {
        body.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:26px;">No AI interviews yet. Launch the full-screen Live Studio or assign one above.</td></tr>';
        return;
      }
      body.innerHTML = state.history.map((m) => {
        const isAssigned = m.status === 'Assigned';
        return `
          <tr>
            <td><strong>${esc(m.candidate_name)}</strong><div style="font-size:0.72rem;color:var(--text-muted);">${esc(m.candidate_email || '')}</div></td>
            <td><strong>${esc(m.job_role)}</strong><div style="font-size:0.72rem;color:var(--text-muted);">${esc(m.company_name || '')} ${m.round_type ? '&middot; ' + esc(m.round_type) : ''}</div></td>
            <td>${isAssigned ? '<span class="badge badge-blue">Waiting</span>' : `<strong style="color:${m.overall_score >= 70 ? 'var(--green-700)' : (m.overall_score >= 52 ? '#b45309' : '#be123c')};font-size:0.95rem;">${m.overall_score}%</strong>`}</td>
            <td style="font-size:0.76rem;">${isAssigned ? (m.due_date ? 'Due ' + esc(m.due_date) : '—') : `T:${m.technical_score}% &bull; C:${m.communication_score}% &bull; S:${m.clarity_score}%`}</td>
            <td><span class="badge ${badgeClass(isAssigned ? 'Assigned' : m.verdict)}">${esc(isAssigned ? 'Assigned' : m.verdict)}</span></td>
            <td style="font-size:0.75rem;color:var(--text-secondary);">${esc(String(m.completed_at || m.created_at || '').slice(0, 16))}<div style="font-size:0.69rem;color:var(--text-muted);">${esc(engineLabel(m.ai_engine))}</div></td>
            <td>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                ${isAssigned
                  ? `<a href="${studioUrl(m.id, m.invite_token)}" class="btn btn-orange btn-sm">Launch &rarr;</a><button type="button" class="btn btn-outline-dark btn-sm ai-copy-btn" data-id="${m.id}" data-token="${esc(m.invite_token || '')}">Copy Link</button>`
                  : `<a href="${studioUrl(m.id, m.invite_token, '&view=report')}" class="btn btn-blue btn-sm">View Report &rarr;</a>`}
                <button type="button" class="btn btn-danger-outline btn-sm ai-del-btn" data-id="${m.id}">Delete</button>
              </div>
            </td>
          </tr>
        `;
      }).join('');

      body.querySelectorAll('.ai-copy-btn').forEach((b) => b.addEventListener('click', () => copyLink(b.dataset.id, b.dataset.token)));
      body.querySelectorAll('.ai-del-btn').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Delete this AI interview record?')) return;
          try {
            await window.Ascenso.api(`/api/mock-interview/${b.dataset.id}`, { method: 'DELETE' });
            window.Ascenso.showToast('Deleted', 'info');
            loadAll();
          } catch (err) {
            window.Ascenso.showToast(err.message, 'error');
          }
        });
      });
    }

    function render() {
      const isAdmin = mode === 'admin';
      container.innerHTML = `
        <div class="card" style="margin-bottom:20px;background:var(--bg-card);border:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:18px;flex-wrap:wrap;padding:24px 26px;">
          <div style="max-width:580px;min-width:0;">
            <span id="aiEngBadge" class="badge badge-green" style="display:none;margin-bottom:10px;"></span>
            <h2 style="color:var(--text-primary);font-size:1.25rem;font-weight:700;margin:0 0 6px;letter-spacing:-0.02em;">Live Screening</h2>
            <p style="color:var(--text-secondary);font-size:0.86rem;margin:0;line-height:1.55;">
              Conduct real-time spoken candidate interviews tailored to the role and job description, with full transcripts and structured hiring scorecards saved automatically.
            </p>
          </div>
          <a href="/ai-interview.html" class="btn btn-orange" style="padding:10px 20px;font-size:0.85rem;flex-shrink:0;">Open Studio &#8599;</a>
        </div>

        <div class="kpi-grid" style="margin-bottom:20px;">
          <div class="kpi-card"><div class="kpi-label">Pending Assigned</div><div class="kpi-val blue" id="aiKpiPending">0</div></div>
          <div class="kpi-card"><div class="kpi-label">Completed</div><div class="kpi-val green" id="aiKpiDone">0</div></div>
          <div class="kpi-card"><div class="kpi-label">Average Score</div><div class="kpi-val orange" id="aiKpiAvg">&mdash;</div></div>
        </div>

        <div id="aiPendingCards"></div>

        ${isAdmin ? `
        <div class="card" style="margin-bottom:22px;">
          <h3 style="color:var(--indigo-950);margin:0 0 4px;">Assign Live AI Interview to Candidate</h3>
          <p style="font-size:0.82rem;color:var(--text-secondary);margin:0 0 14px;">The candidate sees it immediately inside their portal and receives a direct studio link.</p>
          <form id="aiAssignForm">
            <div class="form-group">
              <label class="form-label" for="aiPickRef">Quick-fill from Candidate or Application (Optional)</label>
              <select id="aiPickRef" class="form-select">${buildPickerOptions()}</select>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="aiCandName">Candidate Name *</label>
                <input id="aiCandName" class="form-input" placeholder="Full name" required />
              </div>
              <div class="form-group">
                <label class="form-label" for="aiCandEmail">Candidate Email</label>
                <input id="aiCandEmail" type="email" class="form-input" placeholder="candidate@email.com" />
              </div>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label class="form-label" for="aiRole">Target Role *</label>
                <input id="aiRole" class="form-input" placeholder="e.g., Senior Data Engineer" required />
              </div>
              <div class="form-group">
                <label class="form-label" for="aiCompany">Company / Client</label>
                <input id="aiCompany" class="form-input" placeholder="e.g., Infosys / Google" />
              </div>
            </div>
            <div class="form-row-3">
              <div class="form-group">
                <label class="form-label" for="aiRoundType">Round Type</label>
                <select id="aiRoundType" class="form-select">
                  <option value="Technical Screening">Technical Screening</option>
                  <option value="HR Screening">HR Screening</option>
                  <option value="Client Interview">Client Interview</option>
                  <option value="Behavioral / Leadership">Behavioral / Leadership</option>
                </select>
              </div>
              <div class="form-group">
                <label class="form-label" for="aiVoicePersona">AI Voice</label>
                <select id="aiVoicePersona" class="form-select">
                  ${state.personas.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('')}
                </select>
              </div>
              <div class="form-group">
                <label class="form-label" for="aiDueDate">Due Date</label>
                <input id="aiDueDate" type="date" class="form-input" />
              </div>
            </div>
            <div class="form-group">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px;">
                <label class="form-label" for="aiJdText" style="margin:0;">Job Description (JD) — paste to auto-fill Role &amp; Company</label>
                <button type="button" id="aiAutoGenJdBtn" style="background:none;border:none;color:var(--blue-600,#2563eb);font-size:0.74rem;font-weight:700;cursor:pointer;text-decoration:underline;padding:0;">Auto-fill JD from role</button>
              </div>
              <textarea id="aiJdText" class="form-textarea" style="min-height:76px;" placeholder="Paste JD here (Role &amp; Company auto-fill automatically)..."></textarea>
              <div id="aiJdHint" class="form-hint" style="color:#059669;font-weight:700;display:none;"></div>
            </div>
            <div id="aiAssignErr" class="alert alert-error"></div>
            <button type="submit" class="btn btn-blue" id="aiAssignSubmitBtn">Assign Live AI Interview &rarr;</button>
          </form>
        </div>` : ''}

        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
          <h3 style="color:var(--indigo-950);margin:0;">All AI Interviews &amp; Scorecards</h3>
          <button type="button" class="btn btn-outline-dark btn-sm" id="aiRefreshBtn">Refresh</button>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Candidate</th><th>Role &amp; Round</th><th>Score</th><th>Breakdown</th><th>Status / Verdict</th><th>Date / Engine</th><th>Actions</th></tr>
            </thead>
            <tbody id="aiHistBody"></tbody>
          </table>
        </div>
      `;

      container.querySelector('#aiRefreshBtn').addEventListener('click', loadAll);

      if (isAdmin) {
        const picker = container.querySelector('#aiPickRef');
        picker.dataset.appId = '';
        picker.dataset.candId = '';
        picker.addEventListener('change', async () => {
          const val = picker.value;
          picker.dataset.appId = '';
          picker.dataset.candId = '';
          const jdBox = container.querySelector('#aiJdText');
          const jdHint = container.querySelector('#aiJdHint');
          if (!val) return;
          if (val.startsWith('app:')) {
            const a = (opts.getApplications() || []).find((x) => x.id === Number(val.slice(4)));
            if (!a) return;
            picker.dataset.appId = String(a.id);
            picker.dataset.candId = a.user_id ? String(a.user_id) : '';
            container.querySelector('#aiCandName').value = a.full_name || '';
            container.querySelector('#aiCandEmail').value = a.email || '';
            container.querySelector('#aiRole').value = a.job_title || a.custom_role || '';
            container.querySelector('#aiCompany').value = a.current_company || '';
            jdBox.value = a.custom_jd || a.job_description || '';
            if (!jdBox.value.trim()) {
              jdBox.placeholder = 'Loading saved JD...';
              try {
                const res = await window.Ascenso.api(`/api/applications/${a.id}/jd`);
                const loadedJd = res.jd || res.custom_jd || res.job_description || '';
                if (loadedJd) {
                  jdBox.value = loadedJd;
                  if (jdHint) { jdHint.textContent = 'Loaded saved JD from application.'; jdHint.style.display = 'block'; }
                }
              } catch {}
              jdBox.placeholder = 'Paste JD here (Role & Company auto-fill automatically)...';
            }
          } else if (val.startsWith('cand:')) {
            const c = (opts.getAssignedCandidates() || []).find((x) => x.id === Number(val.slice(5)));
            if (!c) return;
            picker.dataset.candId = String(c.id);
            container.querySelector('#aiCandName').value = c.full_name || '';
            container.querySelector('#aiCandEmail').value = c.email || '';
            container.querySelector('#aiRole').value = String(c.job_titles || '').split(',')[0].trim();
            jdBox.value = c.professional_experience || '';
          }
        });

        const aiJdEl = container.querySelector('#aiJdText');
        const aiHintEl = container.querySelector('#aiJdHint');
        const applyAiParsedJd = () => {
          const raw = aiJdEl.value.trim();
          if (!raw) { if (aiHintEl) aiHintEl.style.display = 'none'; return; }
          if (!window.Ascenso?.parseJdDetails) return;
          const p = window.Ascenso.parseJdDetails(raw);
          const hits = [];
          if (p.role) { container.querySelector('#aiRole').value = p.role; hits.push(`Role: ${p.role}`); }
          if (p.company) { container.querySelector('#aiCompany').value = p.company; hits.push(`Company: ${p.company}`); }
          if (p.location) hits.push(`Loc: ${p.location}`);
          if (aiHintEl) {
            if (hits.length) { aiHintEl.textContent = `Auto-filled from JD → ${hits.join(' • ')}`; aiHintEl.style.display = 'block'; }
            else aiHintEl.style.display = 'none';
          }
        };
        aiJdEl?.addEventListener('paste', () => setTimeout(applyAiParsedJd, 20));
        aiJdEl?.addEventListener('input', () => {
          if (aiJdEl.value.trim().length > 25) applyAiParsedJd();
          else if (!aiJdEl.value.trim() && aiHintEl) aiHintEl.style.display = 'none';
        });
        container.querySelector('#aiAutoGenJdBtn')?.addEventListener('click', () => {
          const role = container.querySelector('#aiRole').value.trim();
          if (!role) { window.Ascenso.showToast('Enter a Target Role first.', 'info'); container.querySelector('#aiRole').focus(); return; }
          aiJdEl.value = window.Ascenso.generateJdForRole(role);
          if (aiHintEl) { aiHintEl.textContent = `Auto-generated template JD for "${role}"`; aiHintEl.style.display = 'block'; }
        });

        container.querySelector('#aiAssignForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const errEl = container.querySelector('#aiAssignErr');
          errEl.classList.remove('show');
          const btn = container.querySelector('#aiAssignSubmitBtn');
          btn.disabled = true; btn.textContent = 'Assigning...';
          try {
            const name = container.querySelector('#aiCandName').value.trim();
            const resp = await window.Ascenso.api('/api/mock-interview/assign', {
              method: 'POST',
              body: {
                candidateName: name,
                candidateEmail: container.querySelector('#aiCandEmail').value.trim(),
                jobRole: container.querySelector('#aiRole').value.trim(),
                companyName: container.querySelector('#aiCompany').value.trim(),
                roundType: container.querySelector('#aiRoundType').value,
                voicePersona: container.querySelector('#aiVoicePersona').value,
                dueDate: container.querySelector('#aiDueDate').value,
                jdText: container.querySelector('#aiJdText').value.trim(),
                applicationId: picker.dataset.appId ? Number(picker.dataset.appId) : null,
                candidateUserId: picker.dataset.candId ? Number(picker.dataset.candId) : null,
              },
            });
            window.Ascenso.showToast(
              resp.emailSent
                ? `Assigned & invite emailed to ${resp.emailTo}!`
                : `Live AI Interview assigned to ${name}! (Add MAIL_WEBHOOK_URL to auto-email invites)`,
              resp.emailSent ? 'success' : 'info'
            );
            e.target.reset();
            picker.dataset.appId = '';
            picker.dataset.candId = '';
            await loadAll();
          } catch (err) {
            errEl.textContent = err.message;
            errEl.classList.add('show');
          } finally {
            btn.disabled = false; btn.textContent = 'Assign Live AI Interview →';
          }
        });
      }

      loadAll();
    }

    render();
    return {
      refresh: loadAll,
      rerenderPicker: () => {
        const p = container.querySelector('#aiPickRef');
        if (p) p.innerHTML = buildPickerOptions();
      },
    };
  }

  window.AscensoMockAI = { mount };
})();
