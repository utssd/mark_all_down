'use strict';

// Generic fetch-based SSE client for MAD's cloud-agents service.
//
// A CloudAgentSession represents one agent run on a remote backend. Routes and
// HTTP methods come from the agent's AGENT.md manifest (manifest.cloud.*) —
// this module has no hard-coded agent IDs or paths, so it can drive any
// hybrid/cloud agent the user drops in.
//
// Path templates: `{sessionId}` is substituted from the session id captured on
// the first response (either the `sessionId` field of a JSON payload or the
// `session` SSE event, whichever arrives first).
//
// Events are delivered via onEvent in the same shape the local worker uses, so
// renderer code stays provider-agnostic:
//   { type: 'progress'|'error'|'done', agentId, message?, result?, cancelled? }

class CloudAgentSession {
  /**
   * @param {{
   *   baseUrl: string,
   *   jwt?: string,
   *   agentId: string,
   *   manifest: object,
   *   onEvent: (evt: object) => void,
   * }} opts
   */
  constructor({ baseUrl, jwt, agentId, manifest, onEvent }) {
    if (!baseUrl) throw new Error('cloud-agents: baseUrl is required');
    if (!manifest?.cloud?.run) {
      throw new Error(`cloud-agents: agent "${agentId}" has no cloud.run route in manifest`);
    }
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.jwt = jwt || '';
    this.agentId = agentId;
    this.manifest = manifest;
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {};
    this.abortController = new AbortController();
    this.sessionId = null;
    this._done = false;
    this._openStreams = 0;
  }

  async run(params) {
    const route = this.manifest.cloud.run;
    const url = this._resolve(route.path, {});
    const res = await this._fetch(route.method || 'POST', url, params);
    await this._consumeSse(res);
  }

  async sendMessage(data) {
    const route = this.manifest.cloud.message;
    if (!route || !this.sessionId) {
      this._fail(!route ? 'cloud.message route not declared' : 'Cloud session ID is missing');
      return;
    }
    try {
      const res = await this._fetch(
        route.method || 'POST',
        this._resolve(route.path, { sessionId: this.sessionId }),
        data,
      );
      await this._consumeSse(res, true);
    } catch (err) {
      this._fail(err.message);
    }
  }

  async cancel() {
    if (this._done) return;
    this._done = true;
    this.abortController.abort();
    this.onEvent({ type: 'done', agentId: this.agentId, result: null, cancelled: true });

    // A slow DELETE must not hold up local cancellation or the next run.
    const route = this.manifest.cloud.cancel;
    if (route && this.sessionId) {
      try {
        await this._fetch(
          route.method || 'DELETE',
          this._resolve(route.path, { sessionId: this.sessionId }),
          undefined,
          AbortSignal.timeout(5000),
        );
      } catch (_) {}
    }
  }

  _fail(message) {
    if (this._done) return;
    this._done = true;
    this.abortController.abort();
    this.onEvent({ type: 'error', agentId: this.agentId, message });
  }

  _resolve(pathTemplate, vars) {
    return pathTemplate.replace(/\{(\w+)\}/g, (_, key) => {
      const v = vars[key];
      return v == null ? '' : encodeURIComponent(String(v));
    });
  }

  async _fetch(method, pathname, body, signal = this.abortController.signal) {
    const url = `${this.baseUrl}${pathname}`;
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream, application/json',
    };
    if (this.jwt) headers['Authorization'] = `Bearer ${this.jwt}`;

    const res = await fetch(url, {
      method,
      headers,
      body: body == null ? undefined : JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      let detail = '';
      try { detail = await res.text(); } catch (_) {}
      throw new Error(`cloud-agents ${method} ${pathname} → HTTP ${res.status}: ${detail || res.statusText}`);
    }
    return res;
  }

  async _consumeSse(res, isMessage = false) {
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      // A message may just acknowledge input while the run stream stays open.
      const payload = isMessage && !contentType.includes('json') ? null : await res.json();
      if (isMessage && !payload?.reason) {
        if (!this._openStreams) this._fail('Cloud agent returned no response stream for this turn');
        return;
      }
      this._handleSseEvent({ event: 'done', data: JSON.stringify(payload) });
      return;
    }

    const reader = res.body?.getReader?.();
    if (!reader) throw new Error('cloud-agents: response body is not readable');
    const decoder = new TextDecoder();
    let buffer = '';
    this._openStreams++;

    try {
      while (!this._done) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        if (done && buffer.trim()) buffer += '\n\n';
        let boundary;
        while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
          const block = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index + boundary[0].length);
          const evt = parseSseBlock(block);
          if (evt && this._handleSseEvent(evt)) {
            reader.cancel().catch(() => {});
            return;
          }
        }
        if (done) break;
      }
    } catch (err) {
      this._fail(err.message);
      return;
    } finally {
      this._openStreams--;
      reader.releaseLock();
    }

    if (!this._done) this._handleSseEvent({ event: 'done', data: '{}' });
  }

  // True ends this HTTP response. A user turn keeps the session routable.
  _handleSseEvent({ event, data }) {
    if (this._done) return true;
    let payload;
    try { payload = JSON.parse(data); } catch (_) { payload = { raw: data }; }
    const translated = translateEvent(event, payload, this.agentId);
    if (event === 'session' || translated.message?.kind === 'session_start' || event === 'done') {
      this.sessionId ||= payload?.session_id || payload?.sessionId;
    }
    if (event === 'session') return false;
    if (translated.type === 'error') {
      this._fail(translated.message);
      return true;
    }
    if (translated.type === 'done') {
      if (translated.result?.reason === 'user_turn' && !this.sessionId) {
        this._fail('Cloud session ID is missing');
        return true;
      }
      this._done = translated.result?.reason !== 'user_turn';
    }
    this.onEvent(translated);
    return translated.type === 'done';
  }
}

function parseSseBlock(block) {
  const lines = block.split(/\r?\n/);
  let event = 'message';
  const dataLines = [];
  for (const raw of lines) {
    if (!raw || raw.startsWith(':')) continue;
    const colon = raw.indexOf(':');
    const field = colon === -1 ? raw : raw.slice(0, colon);
    let value = colon === -1 ? '' : raw.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') dataLines.push(value);
  }
  if (dataLines.length === 0) return null;
  return { event, data: dataLines.join('\n') };
}

function translateEvent(event, payload, agentId) {
  switch (event) {
    case 'progress':
      return { type: 'progress', agentId, message: payload, level: payload?.level || 'info' };
    case 'log':
      return { type: 'progress', agentId, message: payload?.message || '', level: payload?.level || 'info' };
    case 'error':
      return { type: 'error', agentId, message: payload?.message || payload?.error || payload?.raw || 'Unknown error' };
    case 'done':
      return { type: 'done', agentId, result: payload || {}, cancelled: payload?.reason === 'cancelled' };
    case 'cancelled':
      return { type: 'done', agentId, result: null, cancelled: true };
    default:
      // Generic pass-through: anything else becomes a progress event tagged
      // with { kind: event }. Common event names include session_start,
      // speech_*, closing_*, reflection, synthesis_*, round_complete.
      return {
        type: 'progress',
        agentId,
        message: {
          kind: event,
          ...(payload && typeof payload === 'object' && !Array.isArray(payload)
            ? payload
            : { payload }),
        },
        level: 'info',
      };
  }
}

module.exports = { CloudAgentSession };
