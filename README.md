# AI Connect Harness Workbench

[![CI](https://github.com)](https://github.com)

A standalone reference sandbox demonstrating deterministic MCP tool loops, SEP-2127 server discovery, cryptographic one-time approval tokens, idempotent retries, output guards, and offline harness evaluations.

## What It Demonstrates

* **SEP-2127 Server Discovery:** Publishes catalog and server card metadata so clients automatically resolve the MCP transport endpoint.
* **Cryptographic Approval Gates:** Requires a signed, single-use token (minted after operator verification) before executing state-mutating restarts, blocking token replay.
* **Idempotent Retries:** Deduplicates repeated tool calls sharing the same idempotency key by returning the cached execution outcome.
* **Output Guards:** Filters tool responses against secret-leak and withholding rules before data enters the model loop.
* **Offline Evaluation & CI:** Runs deterministic end-to-end tests against a local server and scripted session in GitHub Actions on Node.js 26.

## Project Layout

* **Backend (`server.mjs`):** Stateless Streamable HTTP MCP endpoint exposing service health inspection, token-gated rolling restarts, audit logs, discovery endpoints, and an operator verification route on port `7310`.
* **Frontend (`public/index.html`):** Embeds the chat UI with code-based action verification alongside a live cluster state and audit trace viewer.
* **Test Suite (`workbench.test.mjs`):** Verifies discovery, approval rules, single-use token replay protection, idempotency caching, output guards, and multi-step tool loops.
* **CI Workflow (`.github/workflows/ci.yml`):** Executes the test suite automatically on pushes and pull requests to `main`.

## Quickstart (Node.js 26+)

```bash
npm install
npm test
npm start
```

Open `http://localhost:7310` in your browser and connect your preferred AI provider inside the chat widget.
