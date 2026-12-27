# AI Connect Harness Workbench

A standalone reference workbench built on `@tensorpass/aiconnect` and `@tensorpass/aiconnect-elements` demonstrating **deterministic MCP tool loops**, **permission-aware approval policies**, **output guards**, and **offline scripted harness evaluation**.

## Why This Exists

Most starter examples showcase a single read-only search tool. Production AI applications need strict boundaries between read-only queries and state-mutating actions, plus deterministic tests that verify agent loops without burning API tokens.

This workbench pairs a stateless Streamable HTTP MCP server (`/api/mcp`) with `<aiconnect-chat>` so visitors run multi-step operational workflows on their own AI accounts (AI Wallet, OpenRouter, or TensorPass free answers) at zero inference cost to the host.

## Architecture

1. **Stateless Streamable HTTP MCP Server (`server.mjs`):**
   - `inspect_service` (`readOnlyHint: true`): reads live CPU, latency, and replica health.
   - `restart_service` (`destructiveHint: true`): performs a rolling restart, gated by AI Connect's approval policy (`approval="ask"`).
   - `read_audit_log` (`readOnlyHint: true`): exposes deterministic execution traces at `/api/traces`.
   - Enforces `@tensorpass/aiconnect`'s `checkToolResult` output guard on every tool response.
2. **Browser UI (`public/index.html`):**
   - Embeds `<aiconnect-chat variant="inline" mcp="/api/mcp" approval="ask">` alongside a live cluster & audit trace inspector.
3. **Deterministic Evaluation Suite (`workbench.test.mjs`):**
   - Exercises `McpToolSource`, `decideApproval`, `runConversation`, and `checkToolResult` end-to-end against a local HTTP server and scripted `ProviderSession` using `node:test`.

## Quickstart (Node.js 26+)

```bash
npm install
npm test
npm start
```

Open `http://localhost:7310` in a browser with AI Wallet installed (or sign in with OpenRouter inside the chat widget).
