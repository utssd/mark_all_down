# Cloud Agent Driver

Generic HTTP/SSE client that drives any agent whose `AGENT.md` declares
`execution: cloud` or `execution: hybrid` with `cloud.*` routes.

## What it does

- Reads route templates from the agent's manifest:
  - `cloud.run`     — starts a session (usually `POST`, often streaming SSE)
  - `cloud.message` — sends a mid-run message (optional)
  - `cloud.cancel`  — cancels an active session (optional)
- Substitutes `{sessionId}` in path templates with the id captured from the
  first SSE `session` event or JSON response.
- Forwards events via an `onEvent` callback in the same shape the local worker
  uses, so renderer code stays execution-mode agnostic:
  `{ type: 'progress'|'error'|'done', agentId, message?, result?, cancelled? }`

## Base URL

The cloud service URL comes from user settings
(`settings.cloudAgents.baseUrl`, with legacy fallback to `apiBaseUrl`).
An agent can override the URL and token in `settings.agents[id].server`.
The global agent token applies only to the same origin.

## Using it from a different backend

The service must speak the same minimal protocol:
- Responds with `text/event-stream` or `application/json` to `POST cloud.run`
- Emits SSE `event:` names in `{progress, speech, log, error, done, cancelled, session}`
  (see `translateEvent` in `client.js`)
- A `done` event with `reason: "user_turn"` ends one response and keeps
  the session open for `POST cloud.message`. The message response can
  stream the next turn over SSE.
- Accepts `DELETE cloud.cancel` to terminate a session

Point MAD at `https://your.server/` via Settings → Cloud Agents and drop an
`AGENT.md` in `agents/` with matching `cloud.*` routes.
