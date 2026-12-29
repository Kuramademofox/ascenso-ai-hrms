/* Reusable Robotic AI Mock Interview Module (Voice TTS + Mic STT + Live Scoring + Turso History) */
(function () {
  'use strict';

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  function esc(s) {
    return window.Ascenso ? window.Ascenso.escapeHtml(s) : String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtSec(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function verdictBadge(v) {
    if (v === 'Interview Ready') return 'badge-green';
    if (v === 'Almost Ready') return 'badge-amber';
    return 'badge-red';
  }

  function robotSvg() {
    return `
      <svg class="ai-robot-svg" viewBox="0 0 180 180" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Ascenso AI Robotic Interviewer">
        <defs>
          <linearGradient id="botBody" x1="20" y1="20" x2="160" y2="160" gradientUnits="userSpaceOnUse">
            <stop stop-color="#6366f1"/>
            <stop offset="0.55" stop-color="#8b5cf6"/>
            <stop offset="1" stop-color="#ec4899"/>
          </linearGradient>
          <linearGradient id="botVisor" x1="42" y1="68" x2="138" y2="108" gradientUnits="userSpaceOnUse">
            <stop stop-color="#0f172a"/>
            <stop offset="1" stop-color="#1e1b4b"/>
          </linearGradient>
        </defs>
        <!-- Antenna -->
        <line x1="90" y1="16" x2="90" y2="38" stroke="#a5b4fc" stroke-width="5" stroke-linecap="round"/>
        <circle class="ai-bot-antenna" cx="90" cy="14" r="8" fill="#22d3ee"/>
        <!-- Ears -->
        <rect x="18" y="76" width="14" height="36" rx="7" fill="#38bdf8"/>
        <rect x="148" y="76" width="14" height="36" rx="7" fill="#38bdf8"/>
        <!-- Head -->
        <rect x="30" y="38" width="120" height="106" rx="30" fill="url(#botBody)"/>
        <rect x="36" y="44" width="108" height="94" rx="25" fill="rgba(255,255,255,0.08)"/>
        <!-- Visor -->
        <rect x="44" y="60" width="92" height="52" rx="18" fill="url(#botVisor)" stroke="#38bdf8" stroke-width="2.5"/>
        <!-- Eyes -->
        <g class="ai-bot-eyes">
          <ellipse cx="70" cy="86" rx="10" ry="11" fill="#22d3ee"/>
          <ellipse cx="110" cy="86" rx="10" ry="11" fill="#22d3ee"/>
          <circle cx="73" cy="82" r="3.5" fill="#e0f2fe"/>
          <circle cx="113" cy="82" r="3.5" fill="#e0f2fe"/>
        </g>
        <!-- Mouth Equalizer -->
        <g class="ai-bot-mouth" transform="translate(64, 122)">
          <rect x="0" y="2" width="6" height="8" rx="3" fill="#67e8f9"/>
          <rect x="11" y="0" width="6" height="12" rx="3" fill="#a5f3fc"/>
          <rect x="22" y="-2" width="6" height="16" rx="3" fill="#22d3ee"/>
          <rect x="33" y="0" width="6" height="12" rx="3" fill="#a5f3fc"/>
          <rect x="44" y="2" width="6" height="8" rx="3" fill="#67e8f9"/>
        </g>
        <!-- Shoulders -->
        <path d="M48 150 C48 140 132 140 132 150 L138 168 C138 171 135 174 132 174 L48 174 C45 174 42 171 42 168 Z" fill="#312e81"/>
        <circle cx="90" cy="160" r="6" fill="#22d3ee"/>
      </svg>
    `;
  }

  function speakText(text, enabled, onState) {
    if (!enabled || !window.speechSynthesis) {
      if (onState) onState('idle');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text || ''));
      u.rate = 0.98;
      u.pitch = 1.02;
      const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
      const en = voices.find((v) => /en-(IN|US|GB)/i.test(v.lang) && /natural|google|samantha|zira|david|aria/i.test(v.name))
        || voices.find((v) => /^en/i.test(v.lang));
      if (en) u.voice = en;
      u.onstart = () => onState && onState('speaking');
      u.onend = () => onState && onState('idle');
      u.onerror = () => onState && onState('idle');
      window.speechSynthesis.speak(u);
    } catch {
      if (onState) onState('idle');
    }
  }

  function stopSpeaking() {
    try {
      if (window.speechSynthesis) window.speechSynthesis.cancel();
    } catch { /* ignore */ }
  }

  function mount(container, opts = {}) {
    if (!container) return;
    const mode = opts.mode || 'candidate'; // 'candidate' | 'recruiter' | 'admin'
    const state = {
      phase: 'setup', // setup | live | report
      voiceEnabled: true,
      session: null, // { candidateName, candidateEmail, candidateUserId, applicationId, jobRole, companyName, experienceYears, jdText, jdKeywords, questions }
      qIdx: 0,
      answers: [], // [{ questionId, answer, eval }]
      currentEval: null,
      startedAt: 0,
      timerId: null,
      rec: null,
      listening: false,
      report: null,
      history: [],
    };

    function clearTimer() {
      if (state.timerId) {
        clearInterval(state.timerId);
        state.timerId = null;
      }
    }

    function stopMic() {
      state.listening = false;
      if (state.rec) {
        try { state.rec.stop(); } catch { /* ignore */ }
        state.rec = null;
      }
      const btn = container.querySelector('#aiMicBtn');
      if (btn) {
        btn.classList.remove('listening');
        btn.textContent = 'Speak Answer (Mic)';
      }
    }

    function setBotState(s) {
      const stage = container.querySelector('.ai-bot-stage');
      const pill = container.querySelector('#aiBotStatusPill');
      if (stage) {
        stage.classList.remove('speaking', 'listening', 'thinking');
        if (s === 'speaking' || s === 'listening' || s === 'thinking') stage.classList.add(s);
      }
      if (pill) {
        const labels = {
          idle: 'Ready & Listening',
          speaking: 'Speaking Question...',
          listening: 'Listening to Mic...',
          thinking: 'Analyzing Answer...',
        };
        pill.textContent = labels[s] || 'Ready';
      }
    }

    async function loadHistory() {
      try {
        const data = await window.Ascenso.api('/api/mock-interview/history');
        state.history = data.interviews || [];
        renderHistory();
      } catch (err) {
        const el = container.querySelector('#aiHistoryBody');
        if (el) el.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:18px;">${esc(err.message)}</td></tr>`;
      }
    }

    function renderHistory() {
      const body = container.querySelector('#aiHistoryBody');
      if (!body) return;
      if (!state.history.length) {
        body.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:24px;">No mock interviews completed yet. Start your first robotic AI session above!</td></tr>';
        return;
      }
      body.innerHTML = state.history.map((m) => `
        <tr>
          <td><strong>${esc(m.candidate_name)}</strong><div style="font-size:0.72rem;color:var(--text-muted);">${esc(m.candidate_email || '')}</div></td>
          <td><strong>${esc(m.job_role)}</strong>${m.company_name ? `<div style="font-size:0.72rem;color:var(--text-muted);">${esc(m.company_name)}</div>` : ''}</td>
          <td><strong style="color:${m.overall_score >= 78 ? 'var(--green-700)' : (m.overall_score >= 58 ? '#b45309' : '#be123c')};font-size:0.98rem;">${m.overall_score}%</strong></td>
          <td style="font-size:0.78rem;">T:${m.technical_score}% &bull; C:${m.communication_score}% &bull; S:${m.clarity_score}%</td>
          <td><span class="badge ${verdictBadge(m.verdict)}">${esc(m.verdict)}</span></td>
          <td style="font-size:0.76rem;color:var(--text-secondary);">${esc(String(m.created_at || '').slice(0, 16))}<div style="font-size:0.7rem;color:var(--text-muted);">By ${esc(m.conducted_by_name || m.conducted_by_role)}</div></td>
          <td>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              <button type="button" class="btn btn-blue btn-sm ai-view-report-btn" data-id="${m.id}">Report</button>
              <button type="button" class="btn btn-danger-outline btn-sm ai-del-report-btn" data-id="${m.id}">Delete</button>
            </div>
          </td>
        </tr>
      `).join('');

      body.querySelectorAll('.ai-view-report-btn').forEach((btn) => {
        btn.addEventListener('click', () => openSavedReport(Number(btn.dataset.id)));
      });
      body.querySelectorAll('.ai-del-report-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Delete this saved mock interview report?')) return;
          try {
            await window.Ascenso.api(`/api/mock-interview/${btn.dataset.id}`, { method: 'DELETE' });
            window.Ascenso.showToast('Mock interview deleted', 'info');
            loadHistory();
          } catch (err) {
            window.Ascenso.showToast(err.message, 'error');
          }
        });
      });
    }

    async function openSavedReport(id) {
      try {
        const data = await window.Ascenso.api(`/api/mock-interview/${id}`);
        const iv = data.interview;
        state.phase = 'report';
        state.report = {
          id: iv.id,
          candidateName: iv.candidate_name,
          jobRole: iv.job_role,
          companyName: iv.company_name,
          overallScore: iv.overall_score,
          technicalScore: iv.technical_score,
          communicationScore: iv.communication_score,
          clarityScore: iv.clarity_score,
          verdict: iv.verdict,
          summaryFeedback: iv.summary_feedback,
          durationSeconds: iv.duration_seconds,
          details: iv.details || [],
        };
        render();
        container.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch (err) {
        window.Ascenso.showToast(err.message, 'error');
      }
    }

    function buildPickerOptions() {
      const apps = typeof opts.getApplications === 'function' ? (opts.getApplications() || []) : [];
      const cands = typeof opts.getAssignedCandidates === 'function' ? (opts.getAssignedCandidates() || []) : [];
      const html = ['<option value="">— Manual / Custom Role &amp; JD —</option>'];
      if (mode !== 'candidate' && cands.length) {
        html.push('<optgroup label="Assigned Candidates">');
        cands.forEach((c) => {
          const title = String(c.job_titles || '').split(',')[0].trim();
          html.push(`<option value="cand:${c.id}">${esc(c.full_name)} (${esc(c.email)})${title ? ' — ' + esc(title) : ''}</option>`);
        });
        html.push('</optgroup>');
      }
      if (apps.length) {
        html.push(`<optgroup label="${mode === 'candidate' ? 'My Applications' : 'Submitted Applications'}">`);
        apps.slice(0, 60).forEach((a) => {
          const role = a.job_title || a.custom_role || 'Role';
          const who = mode === 'candidate' ? '' : `${a.full_name} — `;
          html.push(`<option value="app:${a.id}">${esc(who)}${esc(role)}${a.current_company ? ' @ ' + esc(a.current_company) : ''}</option>`);
        });
        html.push('</optgroup>');
      }
      return html.join('');
    }

    function render() {
      clearTimer();
      stopMic();

      if (state.phase === 'setup') {
        container.innerHTML = `
          <div class="ai-interview-hero card">
            <div class="ai-bot-stage">
              ${robotSvg()}
              <span class="ai-bot-pill" id="aiBotStatusPill">Ascenso AI Bot Ready</span>
            </div>
            <div class="ai-setup-form-wrap">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
                <div>
                  <span class="badge badge-blue" style="margin-bottom:6px;">Voice + Mic Enabled</span>
                  <h2 style="color:var(--indigo-950);margin:0;">Robotic AI Mock Interview</h2>
                  <p style="font-size:0.84rem;color:var(--text-secondary);margin:4px 0 0;">
                    ${mode === 'candidate'
                      ? 'Practice realistic role- and JD-specific questions with our talking AI robot. Speak or type answers and get instant scored feedback.'
                      : 'Launch a voice-enabled robotic AI mock interview for any assigned candidate or application and save their readiness report.'}
                  </p>
                </div>
                <label class="ai-voice-toggle">
                  <input type="checkbox" id="aiVoiceToggle" ${state.voiceEnabled ? 'checked' : ''} />
                  <span>AI Voice</span>
                </label>
              </div>

              <div class="form-group">
                <label class="form-label" for="aiPickRef">${mode === 'candidate' ? 'Auto-fill from My Application (Optional)' : 'Auto-fill from Assigned Candidate / Application (Optional)'}</label>
                <select id="aiPickRef" class="form-select">${buildPickerOptions()}</select>
              </div>

              <div class="form-row">
                <div class="form-group">
                  <label class="form-label" for="aiCandName">Candidate Name *</label>
                  <input id="aiCandName" class="form-input" value="${esc(opts.defaultCandidateName ? opts.defaultCandidateName() : '')}" placeholder="Candidate full name" required />
                </div>
                <div class="form-group">
                  <label class="form-label" for="aiRole">Target Role *</label>
                  <input id="aiRole" class="form-input" placeholder="e.g., Data Analyst / Java Developer" required />
                </div>
              </div>

              <div class="form-row-3">
                <div class="form-group">
                  <label class="form-label" for="aiCompany">Company / Client</label>
                  <input id="aiCompany" class="form-input" placeholder="e.g., Google / Infosys" />
                </div>
                <div class="form-group">
                  <label class="form-label" for="aiCandEmail">Candidate Email</label>
                  <input id="aiCandEmail" type="email" class="form-input" value="${esc(opts.defaultCandidateEmail ? opts.defaultCandidateEmail() : '')}" placeholder="candidate@email.com" />
                </div>
                <div class="form-group">
                  <label class="form-label" for="aiExp">Experience (Yrs)</label>
                  <input id="aiExp" type="number" step="0.5" min="0" class="form-input" placeholder="e.g., 4" />
                </div>
              </div>

              <div class="form-group">
                <label class="form-label" for="aiJdText">Job Description (JD) — Tailors questions &amp; scoring</label>
                <textarea id="aiJdText" class="form-textarea" style="min-height:84px;" placeholder="Paste JD here so Ascenso AI asks domain-specific questions and scores keyword coverage..."></textarea>
              </div>

              <div id="aiSetupError" class="alert alert-error"></div>
              <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                <button type="button" class="btn btn-orange" id="aiStartBtn">&#129302; Start AI Mock Interview (6 Questions)</button>
                <span style="font-size:0.76rem;color:var(--text-muted);">${SpeechRec ? 'Mic speech-to-text supported in this browser.' : 'Typing mode active (use Chrome/Edge for mic).'}</span>
              </div>
            </div>
          </div>

          <div style="margin-top:26px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
              <h3 style="color:var(--indigo-950);margin:0;">Saved Mock Interview Reports</h3>
              <button type="button" class="btn btn-outline-dark btn-sm" id="aiRefreshHistBtn">Refresh History</button>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Candidate</th><th>Role &amp; Company</th><th>Overall</th><th>Breakdown</th><th>Verdict</th><th>Date / By</th><th>Actions</th></tr>
                </thead>
                <tbody id="aiHistoryBody"></tbody>
              </table>
            </div>
          </div>
        `;

        container.querySelector('#aiVoiceToggle').addEventListener('change', (e) => {
          state.voiceEnabled = e.target.checked;
          if (!state.voiceEnabled) stopSpeaking();
        });
        container.querySelector('#aiRefreshHistBtn').addEventListener('click', loadHistory);

        const picker = container.querySelector('#aiPickRef');
        picker.dataset.selectedAppId = '';
        picker.dataset.selectedCandId = '';
        picker.addEventListener('change', () => {
          const val = picker.value;
          picker.dataset.selectedAppId = '';
          picker.dataset.selectedCandId = '';
          if (!val) return;
          if (val.startsWith('app:')) {
            const appId = Number(val.slice(4));
            const a = (opts.getApplications() || []).find((x) => x.id === appId);
            if (!a) return;
            picker.dataset.selectedAppId = String(a.id);
            picker.dataset.selectedCandId = a.user_id ? String(a.user_id) : '';
            container.querySelector('#aiCandName').value = a.full_name || '';
            container.querySelector('#aiCandEmail').value = a.email || '';
            container.querySelector('#aiRole').value = a.job_title || a.custom_role || '';
            container.querySelector('#aiCompany').value = a.current_company || '';
            container.querySelector('#aiExp').value = a.experience_years || '';
            container.querySelector('#aiJdText').value = a.custom_jd || a.job_description || '';
          } else if (val.startsWith('cand:')) {
            const cid = Number(val.slice(5));
            const c = (opts.getAssignedCandidates() || []).find((x) => x.id === cid);
            if (!c) return;
            picker.dataset.selectedCandId = String(c.id);
            container.querySelector('#aiCandName').value = c.full_name || '';
            container.querySelector('#aiCandEmail').value = c.email || '';
            container.querySelector('#aiRole').value = String(c.job_titles || '').split(',')[0].trim();
            container.querySelector('#aiCompany').value = '';
            container.querySelector('#aiExp').value = c.experience_years || '';
            container.querySelector('#aiJdText').value = c.professional_experience || '';
          }
        });

        container.querySelector('#aiStartBtn').addEventListener('click', async () => {
          const errEl = container.querySelector('#aiSetupError');
          errEl.classList.remove('show');
          const role = container.querySelector('#aiRole').value.trim();
          const candidateName = container.querySelector('#aiCandName').value.trim() || 'Candidate';
          if (!role && !picker.dataset.selectedAppId) {
            errEl.textContent = 'Please enter a Target Role or pick an application first.';
            errEl.classList.add('show');
            return;
          }
          const btn = container.querySelector('#aiStartBtn');
          btn.disabled = true;
          btn.textContent = 'Starting AI Bot...';
          try {
            const data = await window.Ascenso.api('/api/mock-interview/start', {
              method: 'POST',
              body: {
                role,
                company: container.querySelector('#aiCompany').value.trim(),
                jdText: container.querySelector('#aiJdText').value.trim(),
                experienceYears: Number(container.querySelector('#aiExp').value || 0),
                candidateName,
                candidateEmail: container.querySelector('#aiCandEmail').value.trim(),
                applicationId: picker.dataset.selectedAppId ? Number(picker.dataset.selectedAppId) : null,
                candidateUserId: picker.dataset.selectedCandId ? Number(picker.dataset.selectedCandId) : null,
              },
            });
            state.session = data;
            state.qIdx = 0;
            state.answers = [];
            state.currentEval = null;
            state.startedAt = Date.now();
            state.phase = 'live';
            render();
          } catch (err) {
            errEl.textContent = err.message;
            errEl.classList.add('show');
            btn.disabled = false;
            btn.textContent = 'Start AI Mock Interview (6 Questions)';
          }
        });

        renderHistory();
        loadHistory();
        return;
      }

      if (state.phase === 'live' && state.session) {
        const qs = state.session.questions || [];
        const q = qs[state.qIdx];
        const pct = Math.round(((state.qIdx + (state.currentEval ? 1 : 0)) / qs.length) * 100);
        const ev = state.currentEval;

        container.innerHTML = `
          <div class="card ai-live-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
              <div>
                <span class="badge badge-orange">Question ${state.qIdx + 1} of ${qs.length}</span>
                <span class="badge badge-blue" style="margin-left:6px;">${esc(q.category)}</span>
                <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:4px;">
                  <strong>${esc(state.session.candidateName)}</strong> &bull; ${esc(state.session.jobRole)}${state.session.companyName ? ' @ ' + esc(state.session.companyName) : ''}
                </div>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <span id="aiLiveTimer" class="badge badge-slate" style="font-family:monospace;">00:00</span>
                <label class="ai-voice-toggle"><input type="checkbox" id="aiLiveVoice" ${state.voiceEnabled ? 'checked' : ''} /><span>Voice</span></label>
                <button type="button" class="btn btn-danger-outline btn-sm" id="aiAbortBtn">Exit</button>
              </div>
            </div>
            <div class="ai-progress-track"><div class="ai-progress-fill" style="width:${pct}%;"></div></div>

            <div class="ai-live-grid">
              <div class="ai-bot-stage">
                ${robotSvg()}
                <span class="ai-bot-pill" id="aiBotStatusPill">Ready</span>
                <button type="button" class="btn btn-outline-dark btn-sm" id="aiReplayBtn" style="margin-top:10px;">&#128266; Replay Question</button>
              </div>

              <div class="ai-question-col">
                <div class="ai-speech-bubble">
                  <div style="font-size:0.72rem;font-weight:800;text-transform:uppercase;color:#6366f1;margin-bottom:4px;">Ascenso AI Robot asks:</div>
                  <p style="font-size:1.05rem;line-height:1.55;color:var(--indigo-950);margin:0;font-weight:600;">${esc(q.prompt)}</p>
                  <div style="font-size:0.78rem;color:var(--text-muted);margin-top:8px;"><strong>Coach Hint:</strong> ${esc(q.tip)}</div>
                </div>

                ${!ev ? `
                  <div class="form-group" style="margin-top:14px;">
                    <label class="form-label" for="aiAnswerBox">Your Answer (Speak using Mic or Type)</label>
                    <textarea id="aiAnswerBox" class="form-textarea" style="min-height:130px;" placeholder="Aim for 50–150 words using the STAR method (Situation, Task, Action, Result) with concrete metrics..."></textarea>
                  </div>
                  <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                    <button type="button" class="btn btn-orange" id="aiSubmitAnsBtn">Submit Answer &amp; Score</button>
                    ${SpeechRec ? `<button type="button" class="btn btn-blue" id="aiMicBtn">&#127908; Speak Answer (Mic)</button>` : ''}
                    <button type="button" class="btn btn-outline-dark btn-sm" id="aiSkipBtn">Skip Question</button>
                  </div>
                ` : `
                  <div class="ai-eval-box">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
                      <div style="display:flex;align-items:center;gap:12px;">
                        <div class="ai-score-circle" style="--p:${ev.score};"><span>${ev.score}</span></div>
                        <div>
                          <strong style="color:var(--indigo-950);font-size:1rem;">AI Score: ${ev.score}/100</strong>
                          <div style="font-size:0.78rem;color:var(--text-secondary);">Technical ${ev.technical}% &bull; Communication ${ev.communication}% &bull; Clarity ${ev.clarity}%</div>
                        </div>
                      </div>
                      <button type="button" class="btn btn-orange" id="aiNextBtn">${state.qIdx + 1 < qs.length ? 'Next Question &rarr;' : 'Finish &amp; Save Report &rarr;'}</button>
                    </div>
                    ${ev.strengths.length ? `<div style="font-size:0.82rem;color:#065f46;margin-bottom:6px;"><strong>Strengths:</strong> ${ev.strengths.map(esc).join(' ')}</div>` : ''}
                    ${ev.improvements.length ? `<div style="font-size:0.82rem;color:#9a3412;"><strong>Next Tip:</strong> ${ev.improvements.map(esc).join(' ')}</div>` : ''}
                  </div>
                `}
              </div>
            </div>
          </div>
        `;

        const timerEl = container.querySelector('#aiLiveTimer');
        const updT = () => { if (timerEl) timerEl.textContent = fmtSec((Date.now() - state.startedAt) / 1000); };
        updT();
        state.timerId = setInterval(updT, 1000);

        container.querySelector('#aiLiveVoice').addEventListener('change', (e) => {
          state.voiceEnabled = e.target.checked;
          if (!state.voiceEnabled) stopSpeaking();
        });
        container.querySelector('#aiReplayBtn').addEventListener('click', () => speakText(q.prompt, true, setBotState));
        container.querySelector('#aiAbortBtn').addEventListener('click', () => {
          if (!confirm('Exit this mock interview? Unsaved progress will be discarded.')) return;
          stopSpeaking();
          stopMic();
          state.phase = 'setup';
          state.session = null;
          render();
        });

        if (!ev) {
          speakText(q.prompt, state.voiceEnabled, setBotState);

          const submitAnswer = async (ansText) => {
            stopSpeaking();
            stopMic();
            setBotState('thinking');
            const submitBtn = container.querySelector('#aiSubmitAnsBtn');
            if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Analyzing...'; }
            try {
              const res = await window.Ascenso.api('/api/mock-interview/evaluate-answer', {
                method: 'POST',
                body: { question: q, answer: ansText, jdKeywords: state.session.jdKeywords },
              });
              state.answers.push({ questionId: q.id, answer: ansText });
              state.currentEval = res.evaluation;
              render();
              const feedbackSpeech = res.evaluation.score >= 75
                ? `Great answer! You scored ${res.evaluation.score} out of 100.`
                : `You scored ${res.evaluation.score} out of 100. ${res.evaluation.improvements[0] || ''}`;
              speakText(feedbackSpeech, state.voiceEnabled, setBotState);
            } catch (err) {
              window.Ascenso.showToast(err.message, 'error');
              setBotState('idle');
              if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Submit Answer & Score'; }
            }
          };

          container.querySelector('#aiSubmitAnsBtn').addEventListener('click', () => {
            submitAnswer(container.querySelector('#aiAnswerBox').value.trim());
          });
          container.querySelector('#aiSkipBtn').addEventListener('click', () => submitAnswer(''));

          const micBtn = container.querySelector('#aiMicBtn');
          if (micBtn && SpeechRec) {
            micBtn.addEventListener('click', () => {
              if (state.listening) { stopMic(); setBotState('idle'); return; }
              stopSpeaking();
              const rec = new SpeechRec();
              rec.lang = 'en-IN';
              rec.continuous = true;
              rec.interimResults = true;
              const box = container.querySelector('#aiAnswerBox');
              const baseText = box.value.trim();
              rec.onresult = (e) => {
                let transcript = '';
                for (let i = 0; i < e.results.length; i++) transcript += e.results[i][0].transcript + ' ';
                box.value = `${baseText ? baseText + ' ' : ''}${transcript.trim()}`;
              };
              rec.onend = () => stopMic();
              rec.onerror = () => stopMic();
              state.rec = rec;
              state.listening = true;
              micBtn.classList.add('listening');
              micBtn.textContent = 'Stop Listening';
              setBotState('listening');
              try { rec.start(); } catch { stopMic(); }
            });
          }
        } else {
          container.querySelector('#aiNextBtn').addEventListener('click', async () => {
            stopSpeaking();
            if (state.qIdx + 1 < qs.length) {
              state.qIdx += 1;
              state.currentEval = null;
              render();
              return;
            }
            const nextBtn = container.querySelector('#aiNextBtn');
            nextBtn.disabled = true;
            nextBtn.textContent = 'Saving Report...';
            try {
              const durationSeconds = Math.round((Date.now() - state.startedAt) / 1000);
              const report = await window.Ascenso.api('/api/mock-interview/complete', {
                method: 'POST',
                body: {
                  ...state.session,
                  answers: state.answers,
                  durationSeconds,
                },
              });
              state.report = report;
              state.phase = 'report';
              window.Ascenso.showToast('AI Mock Interview report saved!', 'success');
              render();
              speakText(`Interview complete! Your overall score is ${report.overallScore} percent. Status: ${report.verdict}.`, state.voiceEnabled, setBotState);
            } catch (err) {
              window.Ascenso.showToast(err.message, 'error');
              nextBtn.disabled = false;
              nextBtn.textContent = 'Finish & Save Report →';
            }
          });
        }
        return;
      }

      if (state.phase === 'report' && state.report) {
        const r = state.report;
        container.innerHTML = `
          <div class="card ai-report-card">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:18px;">
              <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;">
                <div class="ai-score-circle lg" style="--p:${r.overallScore};"><span>${r.overallScore}%</span></div>
                <div>
                  <span class="badge ${verdictBadge(r.verdict)}" style="margin-bottom:6px;">${esc(r.verdict)}</span>
                  <h2 style="color:var(--indigo-950);margin:0;">${esc(r.candidateName)} &mdash; ${esc(r.jobRole)}</h2>
                  <p style="font-size:0.84rem;color:var(--text-secondary);margin:4px 0 0;">${r.companyName ? esc(r.companyName) + ' &bull; ' : ''}Duration: ${fmtSec(r.durationSeconds)}</p>
                </div>
              </div>
              <button type="button" class="btn btn-orange" id="aiNewSessionBtn">+ Start New Mock Interview</button>
            </div>

            <div class="kpi-grid" style="margin-bottom:16px;">
              <div class="kpi-card"><div class="kpi-label">Overall Score</div><div class="kpi-val">${r.overallScore}%</div></div>
              <div class="kpi-card"><div class="kpi-label">Technical / JD</div><div class="kpi-val blue">${r.technicalScore}%</div></div>
              <div class="kpi-card"><div class="kpi-label">Communication</div><div class="kpi-val green">${r.communicationScore}%</div></div>
              <div class="kpi-card"><div class="kpi-label">STAR Clarity</div><div class="kpi-val orange">${r.clarityScore}%</div></div>
            </div>

            <div class="alert alert-info show" style="margin-bottom:18px;"><strong>Ascenso AI Summary:</strong> ${esc(r.summaryFeedback)}</div>

            <h3 style="color:var(--indigo-950);margin:0 0 10px;">Question-by-Question Breakdown</h3>
            <div style="display:grid;gap:12px;">
              ${(r.details || []).map((d, i) => `
                <div style="border:1px solid var(--border);border-radius:12px;padding:14px 16px;background:rgba(255,255,255,0.85);">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
                    <strong>Q${i + 1}: ${esc(d.category)}</strong>
                    <span class="badge ${d.score >= 75 ? 'badge-green' : (d.score >= 55 ? 'badge-amber' : 'badge-red')}">${d.score}/100</span>
                  </div>
                  <p style="font-size:0.86rem;color:var(--indigo-950);margin:0 0 6px;font-weight:600;">${esc(d.prompt)}</p>
                  <p style="font-size:0.82rem;color:var(--text-secondary);background:#f8fafc;border-radius:8px;padding:8px 10px;margin:0 0 6px;"><strong>Answer:</strong> ${d.answer ? esc(d.answer) : '<em>(Skipped)</em>'}</p>
                  ${(d.strengths || []).length ? `<div style="font-size:0.79rem;color:#065f46;"><strong>Strengths:</strong> ${d.strengths.map(esc).join(' ')}</div>` : ''}
                  ${(d.improvements || []).length ? `<div style="font-size:0.79rem;color:#9a3412;"><strong>Improve:</strong> ${d.improvements.map(esc).join(' ')}</div>` : ''}
                </div>
              `).join('')}
            </div>
          </div>
        `;
        container.querySelector('#aiNewSessionBtn').addEventListener('click', () => {
          stopSpeaking();
          state.phase = 'setup';
          state.session = null;
          state.report = null;
          render();
        });
      }
    }

    render();
    return { refresh: loadHistory, rerenderPicker: () => { if (state.phase === 'setup') { const p = container.querySelector('#aiPickRef'); if (p) p.innerHTML = buildPickerOptions(); } } };
  }

  window.AscensoMockAI = { mount };
})();
