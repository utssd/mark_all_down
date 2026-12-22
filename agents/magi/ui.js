// MAGI — client-side cloud agent UI (Tier-2).
// Speaks the cloud-agents SSE protocol (session_start, speech_*, closing_*,
// reflection, synthesis_*, round_complete, done), follow-up actions
// (user_reply / continue / synthesize), and WebDAV resume/carry workflows.
//
// Character DISPLAY metadata (names + colors) arrives via the
// `session_start` event. Character BEHAVIOR (prompts, temperatures,
// speaker order, reflection/synthesis logic) is 100% server-side.

'use strict';

// ── Character color fallback (display-only) ─────────────────────────────────
const FALLBACK_COLORS = {
  seneca: '#4a9eff',
  koan:   '#34d399',
  aria:   '#c084fc',
};

// Flavor strings flashed briefly when the user hits Cancel.
const MAGI_STOP_PHRASES = [
  'Enough for now…',
  'Let us pause.',
  'The council rests.',
  'Step back.',
  'Breathing room.',
];

// ── Session view ────────────────────────────────────────────────────────────

class MagiSessionView {
  constructor(root, api) {
    this.root = root;
    this.api = api;
    this.sessionId = null;
    this.speakers = null;
    this.current = { elId: null, buf: '', kind: null };
    this._els = new Map();
    this._unsubscribe = null;
    this._disposed = false;
    this._adoptNextSession = true;
    this._currentRound = 0;
    this.conversation = {
      question: '',
      language: 'English',
      resumeFromMarkdown: null,
      memorySources: null,
    };

    this._bindControls();
    this._bindPrerun();
    this._bindPicker();
    this._initFontSettings().catch(() => {});
    this._refreshPastSessions().catch(() => {});

    if (typeof this.api.onEvent === 'function') {
      this._unsubscribe = this.api.onEvent((evt) => this._maybeDispatch(evt));
    }
  }

  _maybeDispatch(evt) {
    if (this._disposed || !evt) return;
    const evtSessionId = evt.message?.session_id || evt.message?.sessionId || evt.result?.session_id || null;
    if (this.sessionId && evtSessionId && evtSessionId !== this.sessionId) return;
    if (evt.type === 'progress' && evt.message?.kind === 'session_start' && this._adoptNextSession) {
      this.sessionId = evtSessionId || this.sessionId;
      this._adoptNextSession = false;
    }
    this._onEvent(evt);
  }

  // ── Public ────────────────────────────────────────────────────────────────

  async start(params) {
    if (this._disposed || this.root.classList.contains('magi-active')) return;
    const picker = this.root.querySelector('[data-picker-modal]');
    if (picker) picker.hidden = true;
    this.conversation.question = params.question || '';
    this.conversation.language = params.language || 'English';
    if (params.resumeFromMarkdown) this.conversation.resumeFromMarkdown = params.resumeFromMarkdown;
    if (Array.isArray(params.memorySources) && params.memorySources.length) {
      this.conversation.memorySources = params.memorySources.slice();
    }

    const titleEl = this.root.querySelector('[data-question]');
    if (titleEl) titleEl.textContent = this.conversation.question || 'MAGI Council';

    this._setImmersive(true);
    this._setInput(false);
    this._setStatus('running');
    this._setRunning(true);
    this._clearLog();

    const payload = {
      question: this.conversation.question,
      language: this.conversation.language,
    };
    if (this.conversation.resumeFromMarkdown) payload.resumeFromMarkdown = this.conversation.resumeFromMarkdown;
    if (this.conversation.memorySources) payload.memorySources = this.conversation.memorySources;

    try {
      await this.api.startRun(payload);
    } catch (err) {
      this._renderError(err && err.message ? err.message : String(err));
    }
  }

  dispose() {
    this._disposed = true;
    this._unsubscribe?.();
    Promise.resolve(this.api.cancel?.()).catch(() => {});
  }

  // ── DOM bindings ─────────────────────────────────────────────────────────

  _bindControls() {
    const send = this.root.querySelector('[data-action="send"]');
    const cont = this.root.querySelector('[data-action="continue"]');
    const syn = this.root.querySelector('[data-action="synthesize"]');
    const cancel = this.root.querySelector('[data-action="cancel"]');
    const back = this.root.querySelector('[data-action="back"]');
    const toggleFont = this.root.querySelector('[data-action="toggle-font"]');
    const ta = this.root.querySelector('[data-user-input]');
    const pane = this.root.querySelector('[data-messages]');
    const jump = this.root.querySelector('[data-scroll-bottom]');

    if (pane && jump) {
      pane.addEventListener('scroll', () => {
        this._readingEarlier = pane.scrollHeight - pane.clientHeight - pane.scrollTop > 24;
        jump.classList.toggle('hidden', !this._readingEarlier);
      });
      jump.addEventListener('click', () => {
        this._readingEarlier = false;
        jump.classList.add('hidden');
        this._scrollToBottom();
      });
    }

    if (send) send.addEventListener('click', () => this._sendFollowup('user_reply'));
    if (cont) cont.addEventListener('click', () => this._sendFollowup('continue'));
    if (syn) syn.addEventListener('click', () => this._sendFollowup('synthesize'));
    if (cancel) cancel.addEventListener('click', () => this._onCancelClick(cancel));
    if (back) back.addEventListener('click', () => this._resetToSetup());
    if (toggleFont) toggleFont.addEventListener('click', () => this._toggleFontPopover());
    if (ta) {
      ta.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
          ev.preventDefault();
          this._sendFollowup('user_reply');
        }
      });
    }

    // Event delegation: works even if the [data-past-action] buttons are
    // re-rendered by _refreshPastSessions or injected late.
    this.root.addEventListener('click', (ev) => {
      const card = ev.target.closest('[data-past-action]');
      if (!card || !this.root.contains(card)) return;
      ev.preventDefault();
      const mode = card.dataset.pastAction === 'carry' ? 'carry' : 'resume';
      if (mode === 'carry') {
        const question = this.root.querySelector('[data-prerun-question]');
        if (!question?.value.trim()) {
          question?.focus();
          question?.reportValidity();
          return;
        }
      }
      this._openPicker(mode).catch((err) => this._renderError(err.message));
    });
  }

  async _onCancelClick(btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.textContent = MAGI_STOP_PHRASES[Math.floor(Math.random() * MAGI_STOP_PHRASES.length)];
    try {
      await this.api.cancel();
    } catch (err) {
      this._renderError(err.message || String(err));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Cancel';
    }
  }

  async _initFontSettings() {
    const fFam = this.root.querySelector('[data-font-family]');
    const fSize = this.root.querySelector('[data-font-size]');
    if (!fFam || !fSize) return;

    const settings = (typeof this.api.loadSettings === 'function')
      ? await this.api.loadSettings() : null;
    const family = settings?.magi?.fontFamily || 'Georgia, serif';
    const size = Math.min(24, Math.max(12, Number(settings?.magi?.fontSize) || 15));

    this.root.style.setProperty('--magi-font-family', family);
    this.root.style.setProperty('--magi-font-size', `${size}px`);
    fFam.value = family;
    fSize.value = String(size);

    const save = () => {
      if (typeof this.api.saveSettings !== 'function') return;
      Promise.resolve(this.api.saveSettings({
        magi: { fontFamily: fFam.value, fontSize: Number(fSize.value) || 15 },
      })).catch((err) => console.warn('MAGI font settings:', err.message));
    };
    fFam.addEventListener('change', () => {
      this.root.style.setProperty('--magi-font-family', fFam.value);
      save();
    });
    fSize.addEventListener('input', () => {
      if (!fSize.value || !fSize.validity.valid) return;
      this.root.style.setProperty('--magi-font-size', `${fSize.value}px`);
      save();
    });
  }

  async _sendFollowup(action) {
    const input = this.root.querySelector('[data-input-box]');
    if (this._disposed || !input || input.hidden) return;
    const ta = this.root.querySelector('[data-user-input]');
    const text = (ta?.value || '').trim();

    if (action === 'user_reply') {
      if (!text) return;
      this._appendUserMessage(text);
      if (ta) ta.value = '';
    }

    this._setInput(false);
    this._setRunning(true);
    this._setStatus('running');
    try {
      await this.api.sendMessage({ text: action === 'user_reply' ? text : '', action });
    } catch (err) {
      this._renderError(err.message || String(err));
    }
  }

  _setInput(visible) {
    const box = this.root.querySelector('[data-input-box]');
    if (!box) return;
    if (visible) { box.hidden = false; box.classList.remove('hidden'); }
    else { box.hidden = true; box.classList.add('hidden'); }
  }

  _setRunning(running) {
    const cancel = this.root.querySelector('[data-action="cancel"]');
    if (cancel) cancel.hidden = !running;
    const back = this.root.querySelector('[data-action="back"]');
    if (back) back.hidden = running;
  }

  _setStatus(status) {
    const el = this.root.querySelector('[data-status]');
    if (!el) return;
    el.textContent = status;
    el.className = 'agent-status-badge magi-active-status';
    const known = ['idle', 'running', 'done', 'cancelled', 'error'];
    if (known.includes(status)) el.classList.add(`status-${status}`);
  }

  _setImmersive(on) {
    this.root.classList.toggle('magi-active', !!on);
  }

  _toggleFontPopover() {
    const p = this.root.querySelector('[data-font-popover]');
    if (p) p.classList.toggle('hidden');
  }

  _resetToSetup() {
    this.root.querySelector('[data-font-popover]')?.classList.add('hidden');
    const input = this.root.querySelector('[data-user-input]');
    if (input) input.value = '';
    const promptEl = this.root.querySelector('[data-input-prompt]');
    if (promptEl) promptEl.hidden = true;
    this.speakers = null;
    this._paintCompactAvatars();
    this._setImmersive(false);
    this._setInput(false);
    this._setRunning(false);
    this._setStatus('idle');
    this._clearLog();
    this.conversation = { question: '', language: 'English', resumeFromMarkdown: null, memorySources: null };
    this._adoptNextSession = true;
    this.sessionId = null;
    this._currentRound = 0;
    this._refreshPastSessions().catch(() => {});
  }

  _clearLog() {
    const host = this.root.querySelector('[data-messages]');
    if (host) host.innerHTML = '';
    this._readingEarlier = false;
    this.root.querySelector('[data-scroll-bottom]')?.classList.add('hidden');
    this._els.clear();
    this.current = { elId: null, buf: '', kind: null };
    this._currentRound = 0;
  }

  // ── Event dispatch ───────────────────────────────────────────────────────

  _onEvent(evt) {
    if (!evt) return;
    if (evt.type === 'error')  return this._renderError(evt.message);
    if (evt.type === 'done')   return this._onDone(evt);
    if (evt.type !== 'progress') return;
    const m = evt.message;
    if (!m || typeof m !== 'object') return;
    switch (m.kind) {
      case 'session_start':   return this._onSessionStart(m);
      case 'speech_start':    return this._onSpeechStart(m, 'speech');
      case 'speech_delta':    return this._onSpeechDelta(m);
      case 'speech_end':      return this._onSpeechEnd(m);
      case 'closing_start':   return this._onSpeechStart(m, 'closing');
      case 'closing_delta':   return this._onSpeechDelta(m);
      case 'closing_end':     return this._onSpeechEnd(m);
      case 'reflection':      return this._onReflection(m);
      case 'synthesis_start': return this._onSpeechStart(m, 'synthesis');
      case 'synthesis_delta': return this._onSpeechDelta(m);
      case 'synthesis_end':   return this._onSpeechEnd(m);
      case 'round_complete':  return;
      default:                return;
    }
  }

  _onSessionStart(m) {
    this.speakers = Object.create(null);
    const list = Array.isArray(m.speakers) ? m.speakers : [];
    for (const s of list) {
      if (!s || !s.id) continue;
      this.speakers[s.id] = {
        id: s.id,
        name: String(s.name || s.id),
        color: s.color || FALLBACK_COLORS[s.id] || '#888',
      };
    }
    this._paintCompactAvatars();
  }

  _paintCompactAvatars() {
    const host = this.root.querySelector('[data-avatars]');
    if (!host) return;
    host.innerHTML = '';
    const speakers = this.speakers ? Object.values(this.speakers) : [];
    const fallback = speakers.length ? speakers : [
      { id: 'seneca', name: 'S', color: FALLBACK_COLORS.seneca },
      { id: 'koan',   name: 'K', color: FALLBACK_COLORS.koan },
      { id: 'aria',   name: 'A', color: FALLBACK_COLORS.aria },
    ];
    for (const s of fallback) {
      const el = document.createElement('div');
      el.className = 'magi-compact-avatar';
      el.style.setProperty('--member-color', s.color);
      el.textContent = (s.name || '?').trim().charAt(0).toUpperCase() || '?';
      host.append(el);
    }
  }

  _onSpeechStart(m, kind) {
    // Insert a round divider when round number advances (ignore synthesis/closing).
    if (kind === 'speech' && m.round && m.round !== this._currentRound) {
      this._currentRound = m.round;
      this._appendRoundDivider(m.round);
    }
    if (kind === 'closing' && !this.root.querySelector('.magi-closing-words-divider')) {
      this._appendClosingDivider();
    }
    if (kind === 'synthesis' && !this.root.querySelector('.magi-synthesis-divider')) {
      this._appendSynthesisDivider();
    }

    this._removeThinking();
    const el = this._makeSpeechEntry(String(m.speaker_id || 'aria'), kind, m.round || null);
    if (!el) return;
    this.current = { elId: el.dataset.elId, buf: '', kind };
    this._scrollToBottom();
  }

  _onSpeechDelta(m) {
    const el = this._findEl(this.current.elId);
    if (!el) return;
    const body = el.querySelector('.magi-speech-body');
    if (!body) return;
    this.current.buf += (m.text != null ? String(m.text) : '');
    body.textContent = this.current.buf;
    this._scrollToBottom();
  }

  _onSpeechEnd() {
    const el = this._findEl(this.current.elId);
    if (!el) return;
    const body = el.querySelector('.magi-speech-body');
    if (!body) return;
    body.dataset.markdown = this.current.buf;
    this._renderMarkdown(body, this.current.buf);
    this._scrollToBottom();
  }

  _onReflection(m) {
    this._removeThinking();
    const host = this.root.querySelector('[data-messages]');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'magi-speech-entry magi-reflection';
    el.innerHTML = '<div class="magi-speech-header"><span class="magi-speech-name">Reflection</span></div><div class="magi-speech-body"></div>';
    el.querySelector('.magi-speech-body').textContent = String(m.text || '');
    host.append(el);
    this._setInput(true);
    this._setRunning(true);
    this._setStatus('idle');
    const prompt = this.root.querySelector('[data-input-prompt]');
    if (prompt) {
      const txt = String(m.text || '').trim();
      if (txt) { prompt.textContent = txt; prompt.hidden = false; prompt.classList.remove('hidden'); }
    }
    this._scrollToBottom();
  }

  _onDone(evt) {
    this._removeThinking();
    const reason = evt?.result?.reason || (evt?.cancelled ? 'cancelled' : 'unknown');
    if (reason === 'user_turn') {
      this._setStatus('idle');
      this._setInput(true);
      this._setRunning(true); // The session can still be cancelled between rounds.
      return;
    }
    this._setInput(false);
    this._setRunning(false);
    this._setStatus(reason === 'cancelled' || evt?.cancelled ? 'cancelled' : 'done');
    if (reason === 'synthesis' || reason === 'cancelled' || evt?.cancelled) {
      const conversation = this.conversation;
      this._saveTranscript(evt?.cancelled ? 'cancelled' : reason)
        .then(() => this._refreshPastSessions().catch(() => {}))
        .catch((err) => {
          if (this.conversation === conversation) this._renderError(`Failed to save transcript: ${err.message || err}`);
        });
    }
  }

  _renderError(msg) {
    if (this._disposed) return;
    this._setInput(false);
    this._setRunning(false);
    this._setStatus('error');
    this._removeThinking();
    const host = this.root.querySelector('[data-messages]');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'magi-speech-entry magi-error';
    el.innerHTML = '<div class="magi-speech-header"><span class="magi-speech-name">Error</span></div><div class="magi-speech-body"></div>';
    el.querySelector('.magi-speech-body').textContent = String(msg || '');
    host.append(el);
    this._scrollToBottom();
  }

  // ── Rendering helpers ───────────────────────────────────────────────────

  _appendRoundDivider(round) {
    const host = this.root.querySelector('[data-messages]');
    if (!host) return;
    const d = document.createElement('div');
    d.className = 'magi-round-divider';
    d.textContent = `Round ${round}`;
    host.append(d);
  }

  _appendClosingDivider() {
    const host = this.root.querySelector('[data-messages]');
    if (!host) return;
    const d = document.createElement('div');
    d.className = 'magi-round-divider magi-closing-words-divider';
    d.innerHTML = `<span>Closing Words</span>`;
    host.append(d);
  }

  _appendSynthesisDivider() {
    const host = this.root.querySelector('[data-messages]');
    if (!host) return;
    const d = document.createElement('div');
    d.className = 'magi-round-divider magi-synthesis-divider';
    d.innerHTML = `<span>Synthesis</span>`;
    host.append(d);
  }

  _appendUserMessage(text) {
    const host = this.root.querySelector('[data-messages]');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'magi-speech-entry magi-user';
    el.innerHTML =
      '<div class="magi-speech-header">' +
      '  <div class="magi-speech-avatar">Y</div>' +
      '  <span class="magi-speech-name">You</span>' +
      '</div>' +
      '<div class="magi-speech-body"></div>';
    el.querySelector('.magi-speech-body').textContent = text;
    host.append(el);
    this._scrollToBottom();
  }

  _makeSpeechEntry(speakerId, kind, round) {
    const host = this.root.querySelector('[data-messages]');
    if (!host) return null;
    const spk = (this.speakers && this.speakers[speakerId]) || {
      id: speakerId,
      name: speakerId || 'Speaker',
      color: FALLBACK_COLORS[speakerId] || '#8b949e',
    };
    const wrap = document.createElement('div');
    wrap.className = 'magi-speech-entry';
    if (kind === 'closing') wrap.classList.add('magi-closing-words');
    if (kind === 'synthesis') wrap.classList.add('magi-synthesis');
    wrap.style.setProperty('--speech-color', spk.color);
    wrap.dataset.speaker = speakerId || '';

    const initial = (spk.name || '?').trim().charAt(0).toUpperCase() || '?';

    const header = document.createElement('div');
    header.className = 'magi-speech-header';

    const avatar = document.createElement('div');
    avatar.className = 'magi-speech-avatar';
    avatar.textContent = initial;
    avatar.style.borderColor = spk.color;
    avatar.style.color = spk.color;
    header.appendChild(avatar);

    const name = document.createElement('span');
    name.className = 'magi-speech-name';
    name.textContent = spk.name;
    name.style.color = spk.color;
    header.appendChild(name);

    if (round && kind !== 'synthesis') {
      const badge = document.createElement('span');
      badge.className = 'magi-speech-round';
      badge.textContent = `Round ${round}`;
      header.appendChild(badge);
    }

    const body = document.createElement('div');
    body.className = 'magi-speech-body';

    wrap.appendChild(header);
    wrap.appendChild(body);
    host.append(wrap);
    this._registerEl(wrap);
    return wrap;
  }

  _removeThinking() {
    const t = this.root.querySelector('.magi-thinking');
    if (t) t.remove();
  }

  _registerEl(el) {
    const id = `el_${this._els.size + 1}`;
    this._els.set(id, el);
    el.dataset.elId = id;
    return id;
  }

  _findEl(id) { return id ? (this._els.get(id) || null) : null; }

  _renderMarkdown(bodyEl, raw) {
    try {
      if (typeof window !== 'undefined' && typeof window.marked?.parse === 'function') {
        bodyEl.innerHTML = window.DOMPurify.sanitize(window.marked.parse(String(raw || '')), {
          USE_PROFILES: { html: true },
          FORBID_TAGS: ['style', 'form', 'input', 'button', 'img'],
          FORBID_ATTR: ['style', 'id', 'class'],
          ALLOW_DATA_ATTR: false,
        });
        return;
      }
    } catch (_) { /* fall through */ }
    bodyEl.textContent = String(raw || '');
  }

  _scrollToBottom() {
    if (this._readingEarlier) return;
    const pane = this.root.querySelector('[data-messages]');
    if (pane) pane.scrollTop = pane.scrollHeight;
  }

  // ── Past sessions ────────────────────────────────────────────────────────

  async _refreshPastSessions() {
    const panel = this.root.querySelector('[data-past-sessions]');
    const chipHost = this.root.querySelector('[data-past-chips]');
    const hint = this.root.querySelector('[data-past-hint]');
    if (!panel || !chipHost) return;

    const settings = (typeof this.api.loadSettings === 'function')
      ? await this.api.loadSettings() : null;
    if (this._disposed) return;
    if (!settings?.webdav?.url || settings?.magi?.crossSessionEnabled === false) {
      panel.hidden = true;
      return;
    }

    // With WebDAV configured, show the cards even before the first save.
    panel.hidden = false;

    const files = await this._listPastSessions();
    chipHost.innerHTML = '';
    if (!files.length) {
      if (hint) {
        hint.textContent = 'No past sessions yet — your first conversation will appear here.';
        hint.hidden = false;
      }
      return;
    }
    if (hint) { hint.textContent = ''; hint.hidden = true; }
    for (const f of files.slice(0, 12)) {
      const li = document.createElement('li');
      li.className = 'magi-past-chip';
      li.innerHTML =
        `<span class="magi-past-chip-icon">📝</span>` +
        `<span class="magi-past-chip-name">${escapeHtml(prettyName(f))}</span>`;
      li.title = f;
      li.addEventListener('click', () => this._resumeFromPath(f));
      chipHost.append(li);
    }
  }

  async _listPastSessions() {
    if (typeof this.api.webdavList !== 'function') return [];
    try {
      const files = await this.api.webdavList('/magi/');
      return (files || [])
        .filter((f) => f?.type === 'file' && typeof f.path === 'string' && /^\/magi\/[^/]+\.md$/i.test(f.path))
        .map((f) => f.path)
        .sort()
        .reverse();
    } catch (_) {
      return [];
    }
  }

  // ── Pre-run form ─────────────────────────────────────────────────────────

  _bindPrerun() {
    const btn = this.root.querySelector('[data-prerun-start]');
    const ta = this.root.querySelector('[data-prerun-question]');
    const sel = this.root.querySelector('[data-prerun-language]');
    if (!btn || !ta) return;
    const onGo = () => {
      const question = (ta.value || '').trim();
      if (!question) { ta.focus(); return; }
      const language = sel?.value || 'English';
      this.start({ question, language });
    };
    btn.addEventListener('click', onGo);
    ta.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); onGo(); }
    });
  }

  async _resumeFromPath(remotePath) {
    try {
      const content = await this.api.webdavRead(remotePath);
      if (this._disposed || this.root.classList.contains('magi-active')) return;
      if (!content) { this._renderError(`Could not read ${remotePath}`); return; }
      const question = extractQuestionFromMd(content) || this.conversation.question || '(untitled)';
      const ta = this.root.querySelector('[data-prerun-question]');
      if (ta) ta.value = question;
      this.start({ question, language: this.root.querySelector('[data-prerun-language]')?.value || 'English', resumeFromMarkdown: content });
    } catch (err) {
      this._renderError(`Failed to resume: ${err.message || err}`);
    }
  }

  // ── Picker modal ─────────────────────────────────────────────────────────

  _bindPicker() {
    const modal = this.root.querySelector('[data-picker-modal]');
    const confirm = this.root.querySelector('[data-picker-confirm]');
    const cancel = this.root.querySelector('[data-picker-cancel]');
    const backdrop = this.root.querySelector('[data-picker-close]');
    if (!modal) return;

    this._pickerMode = null;
    const close = () => { modal.hidden = true; };
    if (cancel) cancel.addEventListener('click', close);
    if (backdrop) backdrop.addEventListener('click', close);
    if (confirm) confirm.addEventListener('click', () => this._onPickerConfirm(close));
  }

  async _openPicker(mode) {
    const modal = this.root.querySelector('[data-picker-modal]');
    const title = this.root.querySelector('[data-picker-title]');
    const hint = this.root.querySelector('[data-picker-hint]');
    const list = this.root.querySelector('[data-picker-list]');
    const loading = this.root.querySelector('[data-picker-loading]');
    const error = this.root.querySelector('[data-picker-error]');
    const confirm = this.root.querySelector('[data-picker-confirm]');
    if (!modal || !list) return;

    this._pickerMode = mode;
    const request = Symbol();
    this._pickerRequest = request;
    title.textContent = mode === 'carry' ? 'Carry which sessions forward?' : 'Resume which session?';
    hint.textContent = mode === 'carry'
      ? 'Pick one or more past sessions. The council will distill them into memory for a fresh round.'
      : 'Pick one past session. The council will continue exactly where it left off.';
    list.innerHTML = '';
    error.hidden = true;
    error.textContent = '';
    loading.hidden = false;
    confirm.disabled = true;
    modal.hidden = false;

    let files = [];
    try {
      files = await this._listPastSessions();
    } catch (err) {
      error.textContent = String(err?.message || err);
      error.hidden = false;
    }
    if (this._disposed || modal.hidden || request !== this._pickerRequest) return;
    loading.hidden = true;

    if (!files.length) {
      error.textContent = 'No saved MAGI sessions found under /magi/.';
      error.hidden = false;
      return;
    }

    const inputName = 'magi-picker-' + Date.now();
    for (const f of files) {
      const li = document.createElement('li');
      li.className = 'magi-picker-item';
      const input = document.createElement('input');
      input.type = mode === 'carry' ? 'checkbox' : 'radio';
      input.name = inputName;
      input.value = f;
      input.addEventListener('change', () => this._updatePickerConfirmState());
      const name = document.createElement('span');
      name.className = 'magi-picker-item-name';
      name.textContent = prettyName(f);
      const meta = document.createElement('span');
      meta.className = 'magi-picker-item-meta';
      meta.textContent = f;
      li.append(input, name, meta);
      li.addEventListener('click', (e) => {
        if (e.target !== input) input.checked = mode === 'carry' ? !input.checked : true;
        this._updatePickerConfirmState();
      });
      list.append(li);
    }
  }

  _updatePickerConfirmState() {
    const list = this.root.querySelector('[data-picker-list]');
    const confirm = this.root.querySelector('[data-picker-confirm]');
    if (!list || !confirm) return;
    const selected = list.querySelectorAll('input:checked');
    confirm.disabled = selected.length === 0;
  }

  async _onPickerConfirm(close) {
    const list = this.root.querySelector('[data-picker-list]');
    if (!list) return close();
    const selected = Array.from(list.querySelectorAll('input:checked')).map((i) => i.value);
    close();
    if (!selected.length) return;

    if (this._pickerMode === 'carry') {
      const ta = this.root.querySelector('[data-prerun-question]');
      const question = (ta?.value || '').trim();
      if (!question) { ta?.focus(); return; }
      const memorySources = [];
      for (const path of selected) {
        if (this._disposed) return;
        try {
          const markdown = await this.api.webdavRead(path);
          if (markdown) memorySources.push({ path, markdown });
        } catch (err) {
          console.warn('[magi] failed to read memory source', path, err);
        }
      }
      if (!memorySources.length) {
        this._renderError('Could not read any of the selected sessions.');
        return;
      }
      this.start({
        question,
        language: this.root.querySelector('[data-prerun-language]')?.value || 'English',
        memorySources,
      });
    } else {
      await this._resumeFromPath(selected[0]);
    }
  }

  // ── Transcript save ─────────────────────────────────────────────────────

  async _saveTranscript(reason) {
    if (typeof this.api.webdavWrite !== 'function') return;
    const md = this._renderTranscriptMarkdown(reason);
    const slug = (this.conversation.question || 'session')
      .slice(0, 40)
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase() || 'session';
    const stamp = new Date().toISOString().replace(/[:T.]/g, '-');
    const remotePath = `/magi/${stamp}-${slug}.md`;
    const settings = await this.api.loadSettings();
    if (!settings?.webdav?.url || settings?.magi?.crossSessionEnabled === false) return;
    await this.api.webdavWrite(remotePath, md);
  }

  _renderTranscriptMarkdown(reason) {
    const lines = [`# MAGI — ${this.conversation.question || '(untitled)'}`, ''];
    const entries = this.root.querySelectorAll('[data-messages] .magi-speech-entry');
    for (const el of entries) {
      const body = el.querySelector('.magi-speech-body');
      const text = body ? (body.dataset.markdown ?? body.textContent).trim() : el.textContent.trim();
      const nameEl = el.querySelector('.magi-speech-name');
      const who = nameEl ? nameEl.textContent.trim() : '';
      if (el.classList.contains('magi-user')) {
        lines.push(`> **You:** ${text}`, '');
      } else if (el.classList.contains('magi-reflection')) {
        lines.push(`_${text}_`, '');
      } else if (el.classList.contains('magi-synthesis')) {
        lines.push('## Synthesis', '', text, '');
      } else if (el.classList.contains('magi-error')) {
        lines.push(`> _Error: ${text}_`, '');
      } else if (who) {
        const suffix = el.classList.contains('magi-closing-words') ? ' — closing words' : '';
        lines.push(`### ${who}${suffix}`, '', text, '');
      }
    }
    if (reason === 'cancelled') lines.push('', '_(conversation cancelled before synthesis)_');
    return lines.join('\n');
  }
}

// ── HTML escape ─────────────────────────────────────────────────────────────

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function prettyName(remotePath) {
  const base = String(remotePath || '').split('/').pop() || remotePath;
  return base.replace(/\.md$/i, '').replace(/^(\d{4}-\d{2}-\d{2}-\d{2}-\d{2})-/, '$1 — ');
}

function extractQuestionFromMd(content) {
  const m = String(content || '').match(/^#\s*MAGI\s*—\s*(.+?)\s*$/m);
  return m ? m[1] : '';
}

// ── Electron API shim ───────────────────────────────────────────────────────

function buildElectronApiShim({ agentId, params }) {
  let instanceId = null;
  return {
    params,
    onEvent(handler) {
      return window.electronAPI?.onAgentProgress?.((evt) => {
        if (!instanceId || evt?.instanceId !== instanceId) return;
        if (evt.type === 'error' || (evt.type === 'done' && evt.result?.reason !== 'user_turn')) {
          instanceId = null;
        }
        handler(evt);
      });
    },
    async startRun(p) {
      if (!window.electronAPI?.runCloudAgent) throw new Error('runCloudAgent IPC is not available');
      instanceId = `magi_${crypto.randomUUID()}`;
      const res = await window.electronAPI.runCloudAgent({ agentId, instanceId, params: p });
      if (!res?.success) {
        instanceId = null;
        throw new Error(res?.error || 'Failed to start cloud agent');
      }
    },
    async sendMessage(data) {
      if (!instanceId) throw new Error('No active MAGI session');
      const res = await window.electronAPI.cloudAgentMessage({ agentId, instanceId, ...data });
      if (!res?.success) throw new Error(res?.error || 'Failed to send message');
    },
    async cancel() {
      if (!instanceId) return;
      const res = await window.electronAPI.cancelCloudAgent({ agentId, instanceId });
      if (!res?.success) throw new Error(res?.error || 'Failed to cancel cloud agent');
    },
    async loadSettings() {
      return window.electronAPI?.loadSettings ? window.electronAPI.loadSettings() : null;
    },
    async saveSettings(partial) {
      if (!window.electronAPI?.loadSettings || !window.electronAPI?.saveSettings) return;
      const current = (await window.electronAPI.loadSettings()) || {};
      await window.electronAPI.saveSettings({
        ...current,
        magi: { ...current.magi, ...partial.magi },
      });
    },
    async webdavWrite(remotePath, content) {
      if (!window.electronAPI?.webdavWriteFile) throw new Error('webdavWriteFile IPC not available');
      const res = await window.electronAPI.webdavWriteFile({ remotePath, content, createParent: true });
      if (!res || res.success === false) throw new Error(res?.error || 'Failed to write WebDAV file');
    },
    async webdavList(remotePath) {
      if (!window.electronAPI?.webdavListFiles) return [];
      const res = await window.electronAPI.webdavListFiles({ path: remotePath });
      if (!res || res.success === false) return [];
      return Array.isArray(res.items) ? res.items : [];
    },
    async webdavRead(remotePath) {
      if (!window.electronAPI?.webdavReadFile) return '';
      const res = await window.electronAPI.webdavReadFile({ remotePath, skipTrack: true });
      return res?.success ? String(res.content || '') : '';
    },
  };
}

// ── Mount entry ─────────────────────────────────────────────────────────────

let _activeMount = null;

export function mount({ host, api, params }) {
  const root = (host && host.querySelector && host.querySelector('[data-magi]')) || host;
  if (!root) throw new Error('magi: no mount root');

  const providedParams = (api && api.params) || params || {};
  const hostOverrides = (api && typeof api === 'object')
    ? overrideOnly(api, ['onEvent', 'startRun', 'sendMessage', 'cancel', 'loadSettings', 'saveSettings', 'webdavWrite', 'webdavList', 'webdavRead'])
    : {};

  if (_activeMount) { try { _activeMount.unmount(); } catch (_) {} }

  const shim = buildElectronApiShim({ agentId: 'magi', params: providedParams });
  const effectiveApi = { ...shim, ...hostOverrides, params: providedParams };

  const view = new MagiSessionView(root, effectiveApi);

  // Auto-start when caller supplied a question or resume payload.
  const hasQuestion = !!(providedParams.question || providedParams.resume?.question);
  if (hasQuestion) {
    const startOpts = {
      question: providedParams.question || providedParams.resume?.question || '',
      language: providedParams.language || providedParams.resume?.language || 'English',
    };
    if (providedParams.resume?.transcript) startOpts.resumeFromMarkdown = providedParams.resume.transcript;
    else if (providedParams.resume?.resumeFromMarkdown) startOpts.resumeFromMarkdown = providedParams.resume.resumeFromMarkdown;
    if (Array.isArray(providedParams.resume?.memorySources)) startOpts.memorySources = providedParams.resume.memorySources;
    view.start(startOpts);
  }

  const controller = {
    unmount() {
      try { view.dispose(); } catch (_) {}
      if (_activeMount === controller) _activeMount = null;
    },
  };
  _activeMount = controller;
  return controller;
}

export function unmount() {
  _activeMount?.unmount();
}

function overrideOnly(obj, keys) {
  const out = {};
  for (const k of keys) if (typeof obj[k] === 'function') out[k] = obj[k].bind(obj);
  return out;
}

// (ESM only — loaded via dynamic import() from agents/_runtime/ui-host.js)
