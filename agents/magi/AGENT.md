---
name: magi
title: MAGI
description: Three-voice council for navigating a decision.
version: 1.0.0
execution: cloud
cloud:
  run:     { method: POST,   path: /magi/sessions }
  message: { method: POST,   path: "/magi/sessions/{sessionId}/messages" }
  cancel:  { method: DELETE, path: "/magi/sessions/{sessionId}" }
entry:
  ui:
    html: ui.html
    css: ui.css
    js: ui.js
capabilities:
  webdav: write
params:
  - { name: question, type: textarea, label: Your question, required: true }
  - { name: language, type: select, label: Language, options: [English, Chinese, Japanese, Korean, Spanish, French, German, Portuguese, Russian, Arabic], default: English }
---

# MAGI

Ask a question; three voices weigh in; receive a synthesis.

## Privacy

MAGI sends your question, replies, and any transcripts you select for
Resume or Carry to the configured server. The server makes the LLM calls.
The app does not send your local LLM key. If WebDAV is configured, the
app saves synthesized and cancelled sessions in `/magi/` on that server.
