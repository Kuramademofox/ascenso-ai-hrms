/* Humanoid Live Voice AI Interviewer (Gemini Live Native Audio WebSocket + Admin Assign + Auto Scorecard + Classic Fallback) */
(function () {
  'use strict';

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  function esc(s) {
    return window.Ascenso
      ? window.Ascenso.escapeHtml(s)
      : String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtSec(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function verdictBadge(v) {
    if (v === 'Strong Hire' || v === 'Interview Ready') return 'badge-green';
    if (v === 'Almost Ready') return 'badge-amber';
    if (v === 'Pending' || v === 'Assigned') return 'badge-blue';
    return 'badge-red';
  }

  function humanoidSvg(gender = 'female') {
    const hair = gender === 'male'
      ? '<path d="M56 64 C56 30 124 30 124 64 C121 48 109 42 90 42 C71 42 59 48 56 64 Z" fill="#1e293b"/>'
      : '<path d="M46 92 C42 36 66 24 90 24 C114 24 138 36 134 92 C131 62 119 42 90 42 C61 42 49 62 46 92 Z" fill="#312e81"/><path d="M44 86 C42 114 48 134 56 142 L59 94 C54 88 49 84 44 86 Z" fill="#312e81"/><path d="M136 86 C138 114 132 134 124 142 L121 94 C126 88 131 84 136 86 Z" fill="#312e81"/>';
    return `
      <svg class="hm-avatar-svg" viewBox="0 0 180 200" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Humanoid AI Interviewer">
        <defs>
          <radialGradient id="hmAura" cx="50%" cy="42%" r="50%">
            <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.55"/>
            <stop offset="60%" stop-color="#8b5cf6" stop-opacity="0.22"/>
            <stop offset="100%" stop-color="#0f172a" stop-opacity="0"/>
          </radialGradient>
          <linearGradient id="hmSkin" x1="60" y1="42" x2="120" y2="128" gradientUnits="userSpaceOnUse">
            <stop stop-color="#f8fafc"/>
            <stop offset="0.55" stop-color="#e0e7ff"/>
            <stop offset="100%" stop-color="#c7d2fe"/>
          </linearGradient>
          <linearGradient id="hmSuit" x1="40" y1="142" x2="140" y2="200" gradientUnits="userSpaceOnUse">
            <stop stop-color="#1e1b4b"/>
            <stop offset="1" stop-color="#4338ca"/>
          </linearGradient>
        </defs>
        <circle class="hm-aura-ring" cx="90" cy="88" r="82" fill="url(#hmAura)"/>
        <circle class="hm-orbit" cx="90" cy="88" r="68" stroke="rgba(56,189,248,0.45)" stroke-width="1.5" stroke-dasharray="6 8"/>
        <!-- Shoulders & Suit -->
        <path d="M32 198 C34 156 58 144 90 144 C122 144 146 156 148 198 Z" fill="url(#hmSuit)"/>
        <path d="M74 144 L90 176 L106 144 Z" fill="#e0f2fe" opacity="0.9"/>
        <path d="M84 152 L90 186 L96 152 Z" fill="#38bdf8" opacity="0.8"/>
        <!-- Neck -->
        <rect x="78" y="122" width="24" height="28" rx="10" fill="#cbd5e1"/>
        <path d="M78 134 H102" stroke="#38bdf8" stroke-width="1.6" opacity="0.6"/>
        <!-- Subtle Headset Ears -->
        <rect x="47" y="76" width="8" height="24" rx="4" fill="#38bdf8"/>
        <rect x="125" y="76" width="8" height="24" rx="4" fill="#38bdf8"/>
        <!-- Head Shape -->
        <path d="M55 78 C55 44 125 44 125 78 C125 110 110 130 90 130 C70 130 55 110 55 78 Z" fill="url(#hmSkin)" stroke="#93c5fd" stroke-width="1.4"/>
        ${hair}
        <!-- Eyebrows -->
        <path class="hm-brows" d="M67 74 Q74 70 81 74" stroke="#334155" stroke-width="2.4" stroke-linecap="round"/>
        <path class="hm-brows" d="M99 74 Q106 70 113 74" stroke="#334155" stroke-width="2.4" stroke-linecap="round"/>
        <!-- Eyes (blink animation) -->
        <g class="hm-eyes">
          <ellipse cx="74" cy="84" rx="6.2" ry="6.4" fill="#0f172a"/>
          <circle cx="74" cy="84" r="3.4" fill="#06b6d4"/>
          <circle cx="76" cy="81.8" r="1.4" fill="#ffffff"/>
          <ellipse cx="106" cy="84" rx="6.2" ry="6.4" fill="#0f172a"/>
          <circle cx="106" cy="84" r="3.4" fill="#06b6d4"/>
          <circle cx="108" cy="81.8" r="1.4" fill="#ffffff"/>
        </g>
        <!-- Subtle Neural Cheek Lines -->
        <path d="M60 98 L68 102" stroke="#38bdf8" stroke-width="1.1" opacity="0.5"/>
        <path d="M120 98 L112 102" stroke="#38bdf8" stroke-width="1.1" opacity="0.5"/>
        <!-- Nose -->
        <path d="M90 88 L88 99 Q90 101 92 99" stroke="#94a3b8" stroke-width="1.6" stroke-linecap="round" fill="none"/>
        <!-- Dynamic Lip-Sync Mouth -->
        <g class="hm-mouth-wrap">
          <ellipse id="hmMouthOpen" cx="90" cy="112" rx="11" ry="2.2" fill="#475569"/>
          <ellipse id="hmMouthGlow" cx="90" cy="112" rx="7" ry="1" fill="#38bdf8" opacity="0.5"/>
        </g>
        <!-- Glowing Collar Indicator -->
        <circle cx="90" cy="164" r="4" fill="#22d3ee" class="hm-core-dot"/>
      </svg>
    `;
  }

  function floatTo16BitPcmBase64(float32Arr, inputRate, targetRate = 16000) {
    const ratio = inputRate / targetRate;
    const outLen = Math.floor(float32Arr.length / ratio);
    const pcm = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const idx = Math.floor(i * ratio);
      const s = Math.max(-1, Math.min(1, float32Arr[idx]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const bytes = new Uint8Array(pcm.buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  function base64Pcm24kToFloat32(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const pcm = new Int16Array(bytes.buffer);
    const out = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 0x8000;
    return out;
  }

  function speakBrowserFallback(text, enabled, onState) {
    if (!enabled || !window.speechSynthesis) {
      if (onState) onState('idle');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text || ''));
      u.rate = 0.98;
      u.onstart = () => onState && onState('speaking');
      u.onend = () => onState && onState('idle');
      u.onerror = () => onState && onState('idle');
      window.speechSynthesis.speak(u);
    } catch {
      if (onState) onState('idle');
    }
  }

  function mount(container, opts = {}) {
    if (!container) return;
    const mode = opts.mode || 'candidate'; // 'candidate' | 'recruiter' | 'admin'
    const state = {
      phase: 'setup', // setup | live-call | classic | report
      liveEnabled: false,
      personas: [
        { id: 'Aoede', label: 'Aria (Warm Female)', gender: 'female' },
        { id: 'Kore', label: 'Meera (Calm HR Female)', gender: 'female' },
        { id: 'Puck', label: 'Arjun (Friendly Tech Lead)', gender: 'male' },
        { id: 'Charon', label: 'Vikram (Executive Panelist)', gender: 'male' },
      ],
      selectedPersona: 'Aoede',
      voiceEnabled: true,
      history: [],
      report: null,
      // Live Gemini Call state
      ws: null,
      inCtx: null,
      outCtx: null,
      analyser: null,
      micStream: null,
      procNode: null,
      nextPlayTime: 0,
      playingSources: [],
      lipRaf: null,
      muted: false,
      transcript: [], // [{ speaker: 'ai'|'candidate', text, ts }]
      liveContext: null,
      callStartedAt: 0,
      timerId: null,
      // Classic fallback state
      classicSession: null,
      qIdx: 0,
      answers: [],
      currentEval: null,
      rec: null,
      listening: false,
    };

    function clearTimer() {
      if (state.timerId) { clearInterval(state.timerId); state.timerId = null; }
    }

    function stopPlayingAudio() {
      state.playingSources.forEach((src) => { try { src.stop(); } catch { /* ignore */ } });
      state.playingSources = [];
      if (state.outCtx) state.nextPlayTime = state.outCtx.currentTime;
    }

    function cleanupLiveCall() {
      clearTimer();
      if (state.lipRaf) { cancelAnimationFrame(state.lipRaf); state.lipRaf = null; }
      stopPlayingAudio();
      if (state.ws) { try { state.ws.close(); } catch { /* ignore */ } state.ws = null; }
      if (state.procNode) { try { state.procNode.disconnect(); } catch { /* ignore */ } state.procNode = null; }
      if (state.micStream) { state.micStream.getTracks().forEach((t) => t.stop()); state.micStream = null; }
      if (state.inCtx) { try { state.inCtx.close(); } catch { /* ignore */ } state.inCtx = null; }
      if (state.outCtx) { try { state.outCtx.close(); } catch { /* ignore */ } state.outCtx = null; }
      state.analyser = null;
      if (state.rec) { try { state.rec.stop(); } catch { /* ignore */ } state.rec = null; }
      try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch { /* ignore */ }
    }

    function personaGender(id) {
      return (state.personas.find((p) => p.id === id) || {}).gender || 'female';
    }

    function setAvatarState(s) {
      const stage = container.querySelector('.hm-stage');
      const pill = container.querySelector('#hmStatusPill');
      if (stage) {
        stage.classList.remove('speaking', 'listening', 'thinking', 'connecting');
        if (s && s !== 'idle') stage.classList.add(s);
      }
      if (pill) {
        const map = {
          idle: 'Ready & Listening',
          connecting: 'Connecting Live Voice...',
          speaking: 'Speaking Live...',
          listening: 'Hearing You...',
          thinking: 'Thinking...',
        };
        pill.textContent = map[s] || 'Ready';
      }
    }

    function startLipSyncLoop() {
      if (!state.analyser) return;
      const buf = new Uint8Array(state.analyser.frequencyBinCount);
      const tick = () => {
        if (!state.analyser) return;
        state.analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buf.length);
        const mouth = container.querySelector('#hmMouthOpen');
        const glow = container.querySelector('#hmMouthGlow');
        const openAmt = Math.min(10.5, Math.max(2.2, 2.2 + rms * 42));
        if (mouth) mouth.setAttribute('ry', openAmt.toFixed(2));
        if (glow) {
          glow.setAttribute('ry', Math.max(1, openAmt * 0.55).toFixed(2));
          glow.setAttribute('opacity', rms > 0.04 ? '0.9' : '0.35');
        }
        if (rms > 0.045) setAvatarState('speaking');
        else if (state.playingSources.length === 0 && state.ws) setAvatarState('listening');
        state.lipRaf = requestAnimationFrame(tick);
      };
      state.lipRaf = requestAnimationFrame(tick);
    }

    function appendTranscript(speaker, text) {
      const clean = String(text || '').trim();
      if (!clean) return;
      const last = state.transcript[state.transcript.length - 1];
      if (last && last.speaker === speaker && !last.final) {
        last.text = (last.text + ' ' + clean).replace(/\s+/g, ' ').trim();
      } else {
        state.transcript.push({
          speaker,
          text: clean,
          ts: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          final: false,
        });
      }
      renderLiveTranscript();
    }

    function finalizeTranscriptSpeaker(speaker) {
      for (let i = state.transcript.length - 1; i >= 0; i--) {
        if (state.transcript[i].speaker === speaker) {
          state.transcript[i].final = true;
          break;
        }
      }
    }

    function renderLiveTranscript() {
      const el = container.querySelector('#hmTranscriptBox');
      if (!el) return;
      if (!state.transcript.length) {
        el.innerHTML = '<div style="text-align:center;color:var(--text-muted);padding:24px;font-size:0.84rem;">Speak clearly into your microphone — live captions appear here in real time.</div>';
        return;
      }
      el.innerHTML = state.transcript.map((t) => `
        <div class="hm-msg ${t.speaker === 'ai' ? 'ai' : 'cand'}">
          <div class="hm-msg-meta">${t.speaker === 'ai' ? esc(state.liveContext?.personaLabel || 'Ascenso AI') : esc(state.liveContext?.candidateName || 'You')} &bull; ${esc(t.ts)}</div>
          <div>${esc(t.text)}</div>
        </div>
      `).join('');
      el.scrollTop = el.scrollHeight;
    }

    async function loadConfigAndHistory() {
      try {
        const [cfg, hist] = await Promise.all([
          window.Ascenso.api('/api/mock-interview/config'),
          window.Ascenso.api('/api/mock-interview/history'),
        ]);
        state.liveEnabled = Boolean(cfg.liveEnabled);
        if (Array.isArray(cfg.personas) && cfg.personas.length) state.personas = cfg.personas;
        state.history = hist.interviews || [];
        if (state.phase === 'setup') {
          const badge = container.querySelector('#hmEngineBadge');
          if (badge) {
            badge.className = `badge ${state.liveEnabled ? 'badge-green' : 'badge-amber'}`;
            badge.textContent = state.liveEnabled ? 'Live Gemini Native Voice Connected' : 'Fallback Voice Mode (Add GEMINI_API_KEY)';
          }
          renderPendingAssigned();
          renderHistory();
        }
      } catch {
        // ignore quietly
      }
    }

    function renderPendingAssigned() {
      const box = container.querySelector('#hmPendingAssigned');
      if (!box) return;
      const pending = state.history.filter((m) => m.status === 'Assigned');
      if (!pending.length) {
        box.innerHTML = '';
        return;
      }
      box.innerHTML = `
        <div class="card" style="margin-bottom:20px;border-left:5px solid #06b6d4;background:linear-gradient(135deg,#ecfeff 0%,#eef2ff 100%);">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
            <strong style="color:var(--indigo-950);font-size:1.02rem;">&#128276; Assigned Live AI Interviews (${pending.length})</strong>
            <span class="badge badge-blue">Ready to Join</span>
          </div>
          <div style="display:grid;gap:10px;">
            ${pending.map((m) => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:12px 14px;">
                <div>
                  <strong style="color:var(--indigo-950);">${esc(m.candidate_name)} &mdash; ${esc(m.job_role)}</strong>
                  <div style="font-size:0.78rem;color:var(--text-secondary);">
                    ${m.company_name ? esc(m.company_name) + ' &bull; ' : ''}${esc(m.round_type || 'Screening')}
                    ${m.due_date ? ` &bull; Due: <strong>${esc(m.due_date)}</strong>` : ''}
                    ${m.assigned_by_name ? ` &bull; Assigned by ${esc(m.assigned_by_name)}` : ''}
                  </div>
                </div>
                <button type="button" class="btn btn-orange btn-sm hm-join-assigned-btn" data-id="${m.id}">&#127908; Join Live AI Interview &rarr;</button>
              </div>
            `).join('')}
          </div>
        </div>
      `;
      box.querySelectorAll('.hm-join-assigned-btn').forEach((btn) => {
        btn.addEventListener('click', () => startLiveCall({ mockInterviewId: Number(btn.dataset.id) }));
      });
    }

    function renderHistory() {
      const body = container.querySelector('#aiHistoryBody');
      if (!body) return;
      if (!state.history.length) {
        body.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:24px;">No AI interviews yet. Assign one to a candidate or start a live session above!</td></tr>';
        return;
      }
      body.innerHTML = state.history.map((m) => {
        const isAssigned = m.status === 'Assigned';
        return `
        <tr>
          <td><strong>${esc(m.candidate_name)}</strong><div style="font-size:0.72rem;color:var(--text-muted);">${esc(m.candidate_email || '')}</div></td>
          <td><strong>${esc(m.job_role)}</strong><div style="font-size:0.72rem;color:var(--text-muted);">${esc(m.company_name || '')} ${m.round_type ? '&bull; ' + esc(m.round_type) : ''}</div></td>
          <td>${isAssigned ? '<span class="badge badge-blue">Assigned</span>' : `<strong style="color:${m.overall_score >= 70 ? 'var(--green-700)' : (m.overall_score >= 52 ? '#b45309' : '#be123c')};font-size:0.98rem;">${m.overall_score}%</strong>`}</td>
          <td style="font-size:0.76rem;">${isAssigned ? (m.due_date ? 'Due ' + esc(m.due_date) : 'Waiting') : `T:${m.technical_score}% &bull; C:${m.communication_score}% &bull; S:${m.clarity_score}%`}</td>
          <td><span class="badge ${verdictBadge(isAssigned ? 'Assigned' : m.verdict)}">${esc(isAssigned ? 'Pending' : m.verdict)}</span></td>
          <td style="font-size:0.75rem;color:var(--text-secondary);">${esc(String(m.completed_at || m.created_at || '').slice(0, 16))}<div style="font-size:0.69rem;color:var(--text-muted);">${esc(m.ai_engine || 'built-in')}</div></td>
          <td>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
              ${isAssigned
                ? `<button type="button" class="btn btn-orange btn-sm ai-join-row-btn" data-id="${m.id}">Join Live</button>`
                : `<button type="button" class="btn btn-blue btn-sm ai-view-report-btn" data-id="${m.id}">Report</button>`}
              <button type="button" class="btn btn-danger-outline btn-sm ai-del-report-btn" data-id="${m.id}">Delete</button>
            </div>
          </td>
        </tr>`;
      }).join('');

      body.querySelectorAll('.ai-join-row-btn').forEach((btn) => {
        btn.addEventListener('click', () => startLiveCall({ mockInterviewId: Number(btn.dataset.id) }));
      });
      body.querySelectorAll('.ai-view-report-btn').forEach((btn) => {
        btn.addEventListener('click', () => openSavedReport(Number(btn.dataset.id)));
      });
      body.querySelectorAll('.ai-del-report-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Delete this AI interview record?')) return;
          try {
            await window.Ascenso.api(`/api/mock-interview/${btn.dataset.id}`, { method: 'DELETE' });
            window.Ascenso.showToast('Deleted', 'info');
            loadConfigAndHistory();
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
          roundType: iv.round_type,
          aiEngine: iv.ai_engine,
          overallScore: iv.overall_score,
          technicalScore: iv.technical_score,
          communicationScore: iv.communication_score,
          clarityScore: iv.clarity_score,
          verdict: iv.verdict,
          summaryFeedback: iv.summary_feedback,
          durationSeconds: iv.duration_seconds,
          strengths: iv.strengths || [],
          redFlags: iv.redFlags || [],
          details: iv.details || [],
          transcript: iv.transcript || [],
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
        html.push('<optgroup label="Candidates">');
        cands.forEach((c) => {
          const title = String(c.job_titles || '').split(',')[0].trim();
          html.push(`<option value="cand:${c.id}">${esc(c.full_name)} (${esc(c.email)})${title ? ' — ' + esc(title) : ''}</option>`);
        });
        html.push('</optgroup>');
      }
      if (apps.length) {
        html.push(`<optgroup label="${mode === 'candidate' ? 'My Applications' : 'Applications / Submissions'}">`);
        apps.slice(0, 80).forEach((a) => {
          const role = a.job_title || a.custom_role || 'Role';
          const who = mode === 'candidate' ? '' : `${a.full_name} — `;
          html.push(`<option value="app:${a.id}">${esc(who)}${esc(role)}${a.current_company ? ' @ ' + esc(a.current_company) : ''}</option>`);
        });
        html.push('</optgroup>');
      }
      return html.join('');
    }

    async function startLiveCall(payload) {
      cleanupLiveCall();
      state.transcript = [];
      state.callStartedAt = Date.now();
      state.phase = 'live-call';
      state.liveContext = {
        mockInterviewId: payload.mockInterviewId || null,
        candidateName: payload.candidateName || 'Candidate',
        jobRole: payload.role || 'Live Interview',
        companyName: payload.company || '',
        roundType: payload.roundType || 'Technical Screening',
        voicePersona: payload.voicePersona || state.selectedPersona,
        personaLabel: (state.personas.find((p) => p.id === (payload.voicePersona || state.selectedPersona)) || {}).label || 'Aria',
      };
      render();
      setAvatarState('connecting');

      let tok;
      try {
        tok = await window.Ascenso.api('/api/mock-interview/live/token', {
          method: 'POST',
          body: payload,
        });
        state.liveContext = { ...state.liveContext, ...tok.context, personaLabel: tok.personaLabel, voicePersona: tok.voiceName };
        const subEl = container.querySelector('#hmCallMeta');
        if (subEl) subEl.innerHTML = `<strong>${esc(state.liveContext.candidateName)}</strong> &bull; ${esc(state.liveContext.jobRole)}${state.liveContext.companyName ? ' @ ' + esc(state.liveContext.companyName) : ''} &bull; ${esc(state.liveContext.roundType)}`;
      } catch (err) {
        window.Ascenso.showToast(`Live AI unavailable (${err.message}). Switching to classic mode.`, 'error');
        state.phase = 'setup';
        render();
        return;
      }

      // 1. Setup Audio Output (24kHz PCM from Gemini) + Analyser for real-time lip-sync!
      try {
        state.outCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000 });
        state.analyser = state.outCtx.createAnalyser();
        state.analyser.fftSize = 256;
        state.analyser.connect(state.outCtx.destination);
        state.nextPlayTime = state.outCtx.currentTime;
        startLipSyncLoop();
      } catch (err) {
        window.Ascenso.showToast('Audio output failed: ' + err.message, 'error');
      }

      // 2. Request Microphone Permission (16kHz mono stream)
      try {
        state.micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        state.inCtx = new (window.AudioContext || window.webkitAudioContext)();
      } catch {
        window.Ascenso.showToast('Microphone blocked — allow mic access or use the text reply box below!', 'error');
      }

      // 3. Open Gemini Live WebSocket (try primary model, auto-fallback to next live model if needed)
      const modelsToTry = [tok.model, ...(tok.fallbackModels || [])];
      let modelIdx = 0;

      const connectModel = () => {
        const modelName = modelsToTry[modelIdx];
        const ws = new WebSocket(tok.wsUrl);
        state.ws = ws;
        let setupDone = false;

        ws.addEventListener('open', () => {
          ws.send(JSON.stringify({
            setup: {
              model: modelName,
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: tok.voiceName || 'Aoede' },
                  },
                },
              },
              systemInstruction: {
                parts: [{ text: tok.systemInstruction }],
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
            },
          }));
        });

        ws.addEventListener('message', async (ev) => {
          let raw = ev.data;
          if (raw instanceof Blob) raw = await raw.text();
          let msg = null;
          try { msg = JSON.parse(raw); } catch { return; }

          if (msg.setupComplete) {
            setupDone = true;
            setAvatarState('thinking');
            // Wire mic PCM streaming now that setupComplete arrived
            if (state.micStream && state.inCtx) {
              try {
                const src = state.inCtx.createMediaStreamSource(state.micStream);
                const proc = state.inCtx.createScriptProcessor(4096, 1, 1);
                state.procNode = proc;
                const inRate = state.inCtx.sampleRate;
                proc.onaudioprocess = (e) => {
                  if (state.muted || !state.ws || state.ws.readyState !== 1) return;
                  const ch = e.inputBuffer.getChannelData(0);
                  const b64 = floatTo16BitPcmBase64(ch, inRate, 16000);
                  state.ws.send(JSON.stringify({
                    realtimeInput: {
                      mediaChunks: [{ mimeType: 'audio/pcm;rate=16000', data: b64 }],
                    },
                  }));
                };
                src.connect(proc);
                proc.connect(state.inCtx.destination);
              } catch { /* ignore */ }
            }
            // Prompt the AI interviewer to warmly greet the candidate & start immediately!
            ws.send(JSON.stringify({
              clientContent: {
                turns: [{
                  role: 'user',
                  parts: [{ text: `The candidate ${state.liveContext.candidateName} just joined the live interview room. Please greet them warmly by name and ask your first opening question now.` }],
                }],
                turnComplete: true,
              },
            }));
            return;
          }

          const sc = msg.serverContent;
          if (!sc) return;

          if (sc.interrupted) {
            stopPlayingAudio();
            finalizeTranscriptSpeaker('ai');
            setAvatarState('listening');
          }

          if (sc.inputTranscription?.text) {
            finalizeTranscriptSpeaker('ai');
            appendTranscript('candidate', sc.inputTranscription.text);
          }

          if (sc.outputTranscription?.text) {
            finalizeTranscriptSpeaker('candidate');
            appendTranscript('ai', sc.outputTranscription.text);
          }

          if (sc.modelTurn?.parts) {
            for (const part of sc.modelTurn.parts) {
              if (part.inlineData?.data && String(part.inlineData.mimeType || '').includes('audio/pcm') && state.outCtx) {
                if (state.outCtx.state === 'suspended') state.outCtx.resume().catch(() => {});
                const f32 = base64Pcm24kToFloat32(part.inlineData.data);
                const ab = state.outCtx.createBuffer(1, f32.length, 24000);
                ab.getChannelData(0).set(f32);
                const src = state.outCtx.createBufferSource();
                src.buffer = ab;
                src.connect(state.analyser || state.outCtx.destination);
                const startAt = Math.max(state.outCtx.currentTime, state.nextPlayTime);
                src.start(startAt);
                state.nextPlayTime = startAt + ab.duration;
                state.playingSources.push(src);
                src.onended = () => {
                  state.playingSources = state.playingSources.filter((x) => x !== src);
                };
              } else if (part.text && !sc.outputTranscription?.text) {
                appendTranscript('ai', part.text);
              }
            }
          }

          if (sc.turnComplete) {
            finalizeTranscriptSpeaker('ai');
          }
        });

        ws.addEventListener('close', (ev) => {
          if (!setupDone && modelIdx + 1 < modelsToTry.length && state.phase === 'live-call') {
            modelIdx += 1;
            connectModel();
            return;
          }
          if (state.phase === 'live-call' && ev.code !== 1000) {
            setAvatarState('idle');
            window.Ascenso.showToast('Live connection closed — click End & Score to save your interview.', 'info');
          }
        });
      };

      connectModel();
    }

    async function startClassicSession(formVals) {
      const btn = container.querySelector('#aiClassicBtn');
      if (btn) { btn.disabled = true; btn.textContent = 'Starting...'; }
      try {
        const data = await window.Ascenso.api('/api/mock-interview/start', {
          method: 'POST',
          body: formVals,
        });
        state.classicSession = data;
        state.qIdx = 0;
        state.answers = [];
        state.currentEval = null;
        state.callStartedAt = Date.now();
        state.phase = 'classic';
        render();
      } catch (err) {
        window.Ascenso.showToast(err.message, 'error');
        if (btn) { btn.disabled = false; btn.textContent = 'Classic 6-Q Mode'; }
      }
    }

    function readSetupFormValues() {
      const picker = container.querySelector('#aiPickRef');
      return {
        role: container.querySelector('#aiRole')?.value.trim() || '',
        company: container.querySelector('#aiCompany')?.value.trim() || '',
        jdText: container.querySelector('#aiJdText')?.value.trim() || '',
        experienceYears: Number(container.querySelector('#aiExp')?.value || 0),
        candidateName: container.querySelector('#aiCandName')?.value.trim() || 'Candidate',
        candidateEmail: container.querySelector('#aiCandEmail')?.value.trim() || '',
        roundType: container.querySelector('#aiRoundType')?.value || 'Technical Screening',
        voicePersona: container.querySelector('#aiVoicePersona')?.value || 'Aoede',
        dueDate: container.querySelector('#aiDueDate')?.value || '',
        applicationId: picker?.dataset.selectedAppId ? Number(picker.dataset.selectedAppId) : null,
        candidateUserId: picker?.dataset.selectedCandId ? Number(picker.dataset.selectedCandId) : null,
      };
    }

    function render() {
      clearTimer();

      if (state.phase === 'setup') {
        const isAdmin = mode === 'admin';
        container.innerHTML = `
          <div id="hmPendingAssigned"></div>

          <div class="hm-hero card">
            <div class="hm-stage">
              ${humanoidSvg(personaGender(state.selectedPersona))}
              <span class="hm-pill" id="hmStatusPill">Humanoid AI Ready</span>
            </div>
            <div class="ai-setup-form-wrap">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
                <div>
                  <span id="hmEngineBadge" class="badge ${state.liveEnabled ? 'badge-green' : 'badge-amber'}">${state.liveEnabled ? 'Live Gemini Native Voice Connected' : 'Checking Live AI Engine...'}</span>
                  <h2 style="color:var(--indigo-950);margin:6px 0 0;">Live Humanoid AI Interviewer</h2>
                  <p style="font-size:0.84rem;color:var(--text-secondary);margin:4px 0 0;">
                    Real-time two-way human-like voice call with lip-synced humanoid avatar, dynamic follow-ups, mid-sentence barge-in, and auto-graded hiring scorecard saved to Turso DB.
                  </p>
                </div>
              </div>

              <div class="form-group">
                <label class="form-label" for="aiPickRef">${mode === 'candidate' ? 'Auto-fill from My Application (Optional)' : 'Select Candidate / Application (Auto-fills Role & JD)'}</label>
                <select id="aiPickRef" class="form-select">${buildPickerOptions()}</select>
              </div>

              <div class="form-row">
                <div class="form-group">
                  <label class="form-label" for="aiCandName">Candidate Name *</label>
                  <input id="aiCandName" class="form-input" value="${esc(opts.defaultCandidateName ? opts.defaultCandidateName() : '')}" placeholder="Candidate full name" />
                </div>
                <div class="form-group">
                  <label class="form-label" for="aiRole">Target Role *</label>
                  <input id="aiRole" class="form-input" placeholder="e.g., Senior Data Analyst / Java Developer" />
                </div>
              </div>

              <div class="form-row-3">
                <div class="form-group">
                  <label class="form-label" for="aiCompany">Company / Client</label>
                  <input id="aiCompany" class="form-input" placeholder="e.g., Infosys / Google" />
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

              <div class="form-row-3">
                <div class="form-group">
                  <label class="form-label" for="aiRoundType">Interview Round</label>
                  <select id="aiRoundType" class="form-select">
                    <option value="Technical Screening">Technical Screening</option>
                    <option value="HR Screening">HR Screening</option>
                    <option value="Client Interview">Client Interview</option>
                    <option value="Behavioral / Leadership">Behavioral / Leadership</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" for="aiVoicePersona">Humanoid Voice</label>
                  <select id="aiVoicePersona" class="form-select">
                    ${state.personas.map((p) => `<option value="${esc(p.id)}" ${p.id === state.selectedPersona ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
                  </select>
                </div>
                ${isAdmin ? `
                <div class="form-group">
                  <label class="form-label" for="aiDueDate">Due Date (for Assignment)</label>
                  <input id="aiDueDate" type="date" class="form-input" />
                </div>` : '<div></div>'}
              </div>

              <div class="form-group">
                <label class="form-label" for="aiJdText">Job Description (JD)</label>
                <textarea id="aiJdText" class="form-textarea" style="min-height:78px;" placeholder="Paste JD so the humanoid AI asks smart real-world follow-up questions..."></textarea>
              </div>

              <div id="aiSetupError" class="alert alert-error"></div>
              <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                <button type="button" class="btn btn-orange" id="aiStartLiveBtn">&#127908; Start Live Humanoid Call</button>
                ${isAdmin ? `<button type="button" class="btn btn-blue" id="aiAssignBtn">&#128228; Assign to Candidate</button>` : ''}
                <button type="button" class="btn btn-outline-dark btn-sm" id="aiClassicBtn">Classic 6-Q Mode</button>
              </div>
            </div>
          </div>

          <div style="margin-top:26px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
              <h3 style="color:var(--indigo-950);margin:0;">Assigned &amp; Completed AI Interviews</h3>
              <button type="button" class="btn btn-outline-dark btn-sm" id="aiRefreshHistBtn">Refresh</button>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr><th>Candidate</th><th>Role &amp; Round</th><th>Score</th><th>Breakdown</th><th>Status / Verdict</th><th>Date / Engine</th><th>Actions</th></tr>
                </thead>
                <tbody id="aiHistoryBody"></tbody>
              </table>
            </div>
          </div>
        `;

        const picker = container.querySelector('#aiPickRef');
        picker.dataset.selectedAppId = '';
        picker.dataset.selectedCandId = '';
        picker.addEventListener('change', () => {
          const val = picker.value;
          picker.dataset.selectedAppId = '';
          picker.dataset.selectedCandId = '';
          if (!val) return;
          if (val.startsWith('app:')) {
            const a = (opts.getApplications() || []).find((x) => x.id === Number(val.slice(4)));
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
            const c = (opts.getAssignedCandidates() || []).find((x) => x.id === Number(val.slice(5)));
            if (!c) return;
            picker.dataset.selectedCandId = String(c.id);
            container.querySelector('#aiCandName').value = c.full_name || '';
            container.querySelector('#aiCandEmail').value = c.email || '';
            container.querySelector('#aiRole').value = String(c.job_titles || '').split(',')[0].trim();
            container.querySelector('#aiExp').value = c.experience_years || '';
            container.querySelector('#aiJdText').value = c.professional_experience || '';
          }
        });

        container.querySelector('#aiVoicePersona').addEventListener('change', (e) => {
          state.selectedPersona = e.target.value;
          const stage = container.querySelector('.hm-stage');
          if (stage) {
            const pill = stage.querySelector('#hmStatusPill')?.outerHTML || '';
            stage.innerHTML = humanoidSvg(personaGender(state.selectedPersona)) + pill;
          }
        });

        container.querySelector('#aiStartLiveBtn').addEventListener('click', () => {
          const vals = readSetupFormValues();
          const errEl = container.querySelector('#aiSetupError');
          errEl.classList.remove('show');
          if (!vals.role && !vals.applicationId) {
            errEl.textContent = 'Please enter a Target Role (or pick a candidate/application) first.';
            errEl.classList.add('show');
            return;
          }
          startLiveCall(vals);
        });

        const assignBtn = container.querySelector('#aiAssignBtn');
        if (assignBtn) {
          assignBtn.addEventListener('click', async () => {
            const vals = readSetupFormValues();
            const errEl = container.querySelector('#aiSetupError');
            errEl.classList.remove('show');
            if (!vals.candidateName || !vals.role) {
              errEl.textContent = 'Please enter both Candidate Name and Target Role to assign.';
              errEl.classList.add('show');
              return;
            }
            assignBtn.disabled = true;
            assignBtn.textContent = 'Assigning...';
            try {
              await window.Ascenso.api('/api/mock-interview/assign', { method: 'POST', body: vals });
              window.Ascenso.showToast(`Live AI Interview assigned to ${vals.candidateName}!`, 'success');
              await loadConfigAndHistory();
            } catch (err) {
              errEl.textContent = err.message;
              errEl.classList.add('show');
            } finally {
              assignBtn.disabled = false;
              assignBtn.textContent = 'Assign to Candidate';
            }
          });
        }

        container.querySelector('#aiClassicBtn').addEventListener('click', () => {
          const vals = readSetupFormValues();
          const errEl = container.querySelector('#aiSetupError');
          errEl.classList.remove('show');
          if (!vals.role && !vals.applicationId) {
            errEl.textContent = 'Please enter a Target Role first.';
            errEl.classList.add('show');
            return;
          }
          startClassicSession(vals);
        });

        container.querySelector('#aiRefreshHistBtn').addEventListener('click', loadConfigAndHistory);
        renderPendingAssigned();
        renderHistory();
        loadConfigAndHistory();
        return;
      }

      if (state.phase === 'live-call') {
        const ctx = state.liveContext || {};
        container.innerHTML = `
          <div class="card hm-call-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
              <div>
                <span class="badge badge-green">&#9679; LIVE AUDIO</span>
                <span class="badge badge-blue" style="margin-left:6px;">${esc(ctx.personaLabel || 'Ascenso Humanoid AI')}</span>
                <div id="hmCallMeta" style="font-size:0.82rem;color:var(--text-secondary);margin-top:4px;">
                  <strong>${esc(ctx.candidateName || 'Candidate')}</strong> &bull; ${esc(ctx.jobRole || '')}${ctx.companyName ? ' @ ' + esc(ctx.companyName) : ''}
                </div>
              </div>
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                <span id="hmCallTimer" class="badge badge-slate" style="font-family:monospace;">00:00</span>
                <button type="button" class="btn btn-outline-dark btn-sm" id="hmMuteBtn">&#127908; Mute Mic</button>
                <button type="button" class="btn btn-orange btn-sm" id="hmEndScoreBtn">End Call &amp; Get AI Scorecard</button>
              </div>
            </div>

            <div class="hm-call-grid">
              <div class="hm-stage lg connecting">
                ${humanoidSvg(personaGender(ctx.voicePersona))}
                <span class="hm-pill" id="hmStatusPill">Connecting Live Voice...</span>
                <p style="font-size:0.74rem;color:#c7d2fe;margin:10px 0 0;line-height:1.4;">Speak naturally — you can interrupt anytime, just like a real video call.</p>
              </div>

              <div style="display:flex;flex-direction:column;gap:12px;min-width:0;">
                <div class="hm-transcript" id="hmTranscriptBox"></div>
                <form id="hmTextSendForm" style="display:flex;gap:8px;">
                  <input id="hmTextInput" class="form-input" placeholder="Optional: type a reply or code snippet during the live call..." />
                  <button type="submit" class="btn btn-blue btn-sm">Send</button>
                </form>
              </div>
            </div>
          </div>
        `;

        const timerEl = container.querySelector('#hmCallTimer');
        const tick = () => { if (timerEl) timerEl.textContent = fmtSec((Date.now() - state.callStartedAt) / 1000); };
        tick();
        state.timerId = setInterval(tick, 1000);

        container.querySelector('#hmMuteBtn').addEventListener('click', (e) => {
          state.muted = !state.muted;
          e.target.textContent = state.muted ? '🔇 Unmute Mic' : '🎤 Mute Mic';
          if (state.muted) setAvatarState('idle');
        });

        container.querySelector('#hmTextSendForm').addEventListener('submit', (e) => {
          e.preventDefault();
          const inp = container.querySelector('#hmTextInput');
          const txt = inp.value.trim();
          if (!txt || !state.ws || state.ws.readyState !== 1) return;
          inp.value = '';
          finalizeTranscriptSpeaker('ai');
          appendTranscript('candidate', txt);
          finalizeTranscriptSpeaker('candidate');
          state.ws.send(JSON.stringify({
            clientContent: {
              turns: [{ role: 'user', parts: [{ text: txt }] }],
              turnComplete: true,
            },
          }));
          setAvatarState('thinking');
        });

        container.querySelector('#hmEndScoreBtn').addEventListener('click', async (e) => {
          const btn = e.target;
          btn.disabled = true;
          btn.textContent = 'Generating AI Scorecard...';
          const durationSeconds = Math.round((Date.now() - state.callStartedAt) / 1000);
          const transcriptCopy = state.transcript.map(({ speaker, text, ts }) => ({ speaker, text, ts }));
          const ctxCopy = { ...state.liveContext };
          cleanupLiveCall();
          try {
            const report = await window.Ascenso.api('/api/mock-interview/live/complete', {
              method: 'POST',
              body: { ...ctxCopy, durationSeconds, transcript: transcriptCopy },
            });
            state.report = report;
            state.phase = 'report';
            window.Ascenso.showToast('AI Interview scorecard saved!', 'success');
            render();
          } catch (err) {
            window.Ascenso.showToast(err.message, 'error');
            state.phase = 'setup';
            render();
          }
        });

        renderLiveTranscript();
        return;
      }

      if (state.phase === 'classic' && state.classicSession) {
        const qs = state.classicSession.questions || [];
        const q = qs[state.qIdx];
        const pct = Math.round(((state.qIdx + (state.currentEval ? 1 : 0)) / qs.length) * 100);
        const ev = state.currentEval;

        container.innerHTML = `
          <div class="card hm-call-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
              <div>
                <span class="badge badge-orange">Question ${state.qIdx + 1} of ${qs.length}</span>
                <span class="badge badge-blue" style="margin-left:6px;">${esc(q.category)}</span>
              </div>
              <button type="button" class="btn btn-danger-outline btn-sm" id="aiAbortBtn">Exit</button>
            </div>
            <div class="ai-progress-track"><div class="ai-progress-fill" style="width:${pct}%;"></div></div>
            <div class="hm-call-grid" style="margin-top:16px;">
              <div class="hm-stage">
                ${humanoidSvg(personaGender(state.selectedPersona))}
                <span class="hm-pill" id="hmStatusPill">Classic Mode</span>
                <button type="button" class="btn btn-outline-dark btn-sm" id="aiReplayBtn" style="margin-top:10px;">&#128266; Replay</button>
              </div>
              <div>
                <div class="ai-speech-bubble">
                  <p style="font-size:1.02rem;line-height:1.5;color:var(--indigo-950);margin:0;font-weight:600;">${esc(q.prompt)}</p>
                  <div style="font-size:0.78rem;color:var(--text-muted);margin-top:8px;"><strong>Hint:</strong> ${esc(q.tip)}</div>
                </div>
                ${!ev ? `
                  <div class="form-group" style="margin-top:12px;">
                    <textarea id="aiAnswerBox" class="form-textarea" style="min-height:120px;" placeholder="Type or use Mic to answer..."></textarea>
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button type="button" class="btn btn-orange" id="aiSubmitAnsBtn">Submit Answer</button>
                    ${SpeechRec ? `<button type="button" class="btn btn-blue" id="aiMicBtn">&#127908; Mic</button>` : ''}
                    <button type="button" class="btn btn-outline-dark btn-sm" id="aiSkipBtn">Skip</button>
                  </div>
                ` : `
                  <div class="ai-eval-box">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
                      <strong>Score: ${ev.score}/100</strong>
                      <button type="button" class="btn btn-orange btn-sm" id="aiNextBtn">${state.qIdx + 1 < qs.length ? 'Next &rarr;' : 'Finish &amp; Save'}</button>
                    </div>
                    ${ev.strengths.length ? `<div style="font-size:0.82rem;color:#065f46;">${ev.strengths.map(esc).join(' ')}</div>` : ''}
                    ${ev.improvements.length ? `<div style="font-size:0.82rem;color:#9a3412;">${ev.improvements.map(esc).join(' ')}</div>` : ''}
                  </div>
                `}
              </div>
            </div>
          </div>
        `;

        container.querySelector('#aiAbortBtn').addEventListener('click', () => { cleanupLiveCall(); state.phase = 'setup'; render(); });
        container.querySelector('#aiReplayBtn').addEventListener('click', () => speakBrowserFallback(q.prompt, true, setAvatarState));
        if (!ev) {
          speakBrowserFallback(q.prompt, true, setAvatarState);
          const submitAns = async (ansText) => {
            if (state.rec) { try { state.rec.stop(); } catch {} }
            const res = await window.Ascenso.api('/api/mock-interview/evaluate-answer', {
              method: 'POST',
              body: { question: q, answer: ansText, jdKeywords: state.classicSession.jdKeywords },
            });
            state.answers.push({ questionId: q.id, answer: ansText });
            state.currentEval = res.evaluation;
            render();
          };
          container.querySelector('#aiSubmitAnsBtn').addEventListener('click', () => submitAns(container.querySelector('#aiAnswerBox').value.trim()));
          container.querySelector('#aiSkipBtn').addEventListener('click', () => submitAns(''));
          const micBtn = container.querySelector('#aiMicBtn');
          if (micBtn && SpeechRec) {
            micBtn.addEventListener('click', () => {
              if (state.rec) { try { state.rec.stop(); } catch {} state.rec = null; micBtn.textContent = '🎤 Mic'; return; }
              const rec = new SpeechRec();
              rec.lang = 'en-IN';
              rec.continuous = true;
              rec.interimResults = true;
              const box = container.querySelector('#aiAnswerBox');
              const base = box.value.trim();
              rec.onresult = (e) => {
                let t = '';
                for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript + ' ';
                box.value = `${base ? base + ' ' : ''}${t.trim()}`;
              };
              state.rec = rec;
              micBtn.textContent = 'Stop Mic';
              try { rec.start(); } catch {}
            });
          }
        } else {
          container.querySelector('#aiNextBtn').addEventListener('click', async () => {
            if (state.qIdx + 1 < qs.length) { state.qIdx += 1; state.currentEval = null; render(); return; }
            const report = await window.Ascenso.api('/api/mock-interview/complete', {
              method: 'POST',
              body: { ...state.classicSession, answers: state.answers, durationSeconds: Math.round((Date.now() - state.callStartedAt) / 1000) },
            });
            state.report = report;
            state.phase = 'report';
            render();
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
                  ${r.aiEngine ? `<span class="badge badge-slate" style="margin-left:6px;">${esc(r.aiEngine)}</span>` : ''}
                  <h2 style="color:var(--indigo-950);margin:0;">${esc(r.candidateName)} &mdash; ${esc(r.jobRole)}</h2>
                  <p style="font-size:0.84rem;color:var(--text-secondary);margin:4px 0 0;">${r.companyName ? esc(r.companyName) + ' &bull; ' : ''}${r.roundType ? esc(r.roundType) + ' &bull; ' : ''}Duration: ${fmtSec(r.durationSeconds)}</p>
                </div>
              </div>
              <button type="button" class="btn btn-orange" id="aiNewSessionBtn">&larr; Back / New Interview</button>
            </div>

            <div class="kpi-grid" style="margin-bottom:16px;">
              <div class="kpi-card"><div class="kpi-label">Overall Score</div><div class="kpi-val">${r.overallScore}%</div></div>
              <div class="kpi-card"><div class="kpi-label">Technical / JD</div><div class="kpi-val blue">${r.technicalScore}%</div></div>
              <div class="kpi-card"><div class="kpi-label">Communication</div><div class="kpi-val green">${r.communicationScore}%</div></div>
              <div class="kpi-card"><div class="kpi-label">Clarity / STAR</div><div class="kpi-val orange">${r.clarityScore}%</div></div>
            </div>

            <div class="alert alert-info show" style="margin-bottom:16px;"><strong>AI Hiring Summary:</strong> ${esc(r.summaryFeedback)}</div>

            <div class="form-row" style="margin-bottom:18px;">
              <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;padding:12px 14px;">
                <strong style="color:#065f46;font-size:0.85rem;">Strengths</strong>
                <ul style="margin:6px 0 0;padding-left:18px;font-size:0.82rem;color:#064e3b;">
                  ${(r.strengths || []).length ? r.strengths.map((s) => `<li>${esc(s)}</li>`).join('') : '<li>Completed session.</li>'}
                </ul>
              </div>
              <div style="background:#fff1f2;border:1px solid #fecdd3;border-radius:12px;padding:12px 14px;">
                <strong style="color:#9f1239;font-size:0.85rem;">Gaps / Red Flags</strong>
                <ul style="margin:6px 0 0;padding-left:18px;font-size:0.82rem;color:#881337;">
                  ${(r.redFlags || []).length ? r.redFlags.map((s) => `<li>${esc(s)}</li>`).join('') : '<li>No major red flags flagged.</li>'}
                </ul>
              </div>
            </div>

            ${(r.details || []).length ? `
              <h3 style="color:var(--indigo-950);margin:0 0 10px;">Question Breakdown</h3>
              <div style="display:grid;gap:10px;margin-bottom:18px;">
                ${r.details.map((d, i) => `
                  <div style="border:1px solid var(--border);border-radius:12px;padding:12px 14px;background:#fff;">
                    <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;">
                      <strong>Q${i + 1}: ${esc(d.category)}</strong>
                      <span class="badge ${d.score >= 70 ? 'badge-green' : (d.score >= 52 ? 'badge-amber' : 'badge-red')}">${d.score}/100</span>
                    </div>
                    <div style="font-size:0.84rem;font-weight:600;color:var(--indigo-950);margin-bottom:4px;">${esc(d.prompt)}</div>
                    <div style="font-size:0.81rem;color:var(--text-secondary);background:#f8fafc;border-radius:8px;padding:8px 10px;">${d.answer ? esc(d.answer) : '<em>(No response)</em>'}</div>
                  </div>
                `).join('')}
              </div>` : ''}

            ${(r.transcript || []).length ? `
              <h3 style="color:var(--indigo-950);margin:0 0 10px;">Full Live Conversation Transcript</h3>
              <div class="hm-transcript" style="max-height:300px;">
                ${r.transcript.map((t) => `
                  <div class="hm-msg ${t.speaker === 'ai' ? 'ai' : 'cand'}">
                    <div class="hm-msg-meta">${t.speaker === 'ai' ? 'Ascenso AI Interviewer' : esc(r.candidateName)} ${t.ts ? '&bull; ' + esc(t.ts) : ''}</div>
                    <div>${esc(t.text)}</div>
                  </div>
                `).join('')}
              </div>` : ''}
          </div>
        `;
        container.querySelector('#aiNewSessionBtn').addEventListener('click', () => {
          cleanupLiveCall();
          state.phase = 'setup';
          state.report = null;
          render();
        });
      }
    }

    render();
    return {
      refresh: loadConfigAndHistory,
      rerenderPicker: () => {
        if (state.phase === 'setup') {
          const p = container.querySelector('#aiPickRef');
          if (p) p.innerHTML = buildPickerOptions();
        }
      },
    };
  }

  window.AscensoMockAI = { mount };
})();
