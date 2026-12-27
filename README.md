# AI Connect Harness Workbench

[![CI](https://github.com/rdxhemadri/aiconnect-harness-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/rdxhemadri/aiconnect-harness-workbench/actions/workflows/ci.yml)
[![Open in StackBlitz](https://stackblitz.com)](https://stackblitz.com{repo})

A reference sandbox built on `@tensorpass/aiconnect` and `@tensorpass/aiconnect-elements` demonstrating **SEP-2127 MCP discovery**, **one-time approval tokens**, **idempotency keys**, **output guards**, and **offline harness evaluation**.

## Key Features

1. **SEP-2127 MCP Discovery (`server.mjs`):** Serves `/.well-known/ai-catalog.json` and `/mcp/server-card` alongside `<link rel="mcp">` so clients discover `/api/mcp` automatically.
2. **Cryptographic Approval & Idempotency (`@tensorpass/aiconnect/approval-token`):** Gates `restart_service` behind `verifyApprovalToken` with a single-use `MemoryApprovalTokenStore` and deduplicates retries via `app.tensorpass/idempotencyKey`.
3. **Output Guards (`checkToolResult`):** Scans tool responses for leaked tokens or internal markers before they reach the model.
4. **Deterministic Evaluation (`workbench.test.mjs`):** Runs 6 offline `node:test` checks covering discovery, approval rules, token replay rejection, idempotency, guards, and multi-step tool loops.

## Quickstart (Node.js 26+)

```bash
npm install
npm test
npm start
```

Open `http://localhost:7310` in a browser with AI Wallet installed or sign in via OpenRouter inside the chat widget.
