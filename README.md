# AI Connect Harness Workbench

[![CI](https://github.com/rdxhemadri/aiconnect-harness-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/rdxhemadri/aiconnect-harness-workbench/actions/workflows/ci.yml)

**Deterministic MCP tool-loop workbench, cryptographic approval-gate reference, and offline harness evaluation suite built on [`@tensorpass/aiconnect`](https://github.com/tensorpass/aiconnect).**

This repository demonstrates how to wire **browser-side visitor inference (BYOK / AI Wallet)** to **server-side MCP tools** with production-grade safety invariants—zero server-side LLM keys, single-use cryptographic approval tokens, retry-safe idempotency, salted prompt-injection guards, and deterministic offline tests that run in milliseconds without external network calls.

---

## Why This Workbench Exists

Most MCP and agent demos leave out the hardest engineering problems that break in production:
1. **Zero-Cost, Zero-Key Server Inference:** The server hosts only domain data and MCP tools (`server.mjs`). All model calls execute through the visitor's own AI Wallet or OpenRouter session via `@tensorpass/aiconnect-elements`.
2. **Defense-in-Depth on Tool Execution:** Client-side approval prompts alone can be bypassed. This workbench pairs client-side policy rules (`ask` / `verify`) with server-side HMAC-bound, single-use approval tokens (`@tensorpass/aiconnect/approval-token`) and idempotency keys (`app.tensorpass/idempotencyKey`).
3. **Deterministic Harness Evaluation:** Rather than relying on flaky live LLM calls in CI, `workbench.test.mjs` exercises the full `runConversation` loop, MCP discovery, token replay rejection, and output guards against deterministic test doubles.

---

## Architecture & Request Lifecycle

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Browser (Visitor Session)                                                    │
│  ┌──────────────────────────┐        ┌────────────────────────────────────┐  │
│  │ <aiconnect-chat>         │───────▶│ AI Wallet / Web Account            │  │
│  │ (Web Component + Guards) │◀───────│ (ChatGPT, Claude, Gemini, OR, etc) │  │
│  └────────────┬─────────────┘        └────────────────────────────────────┘  │
│               │                                                              │
│               │ 1. SEP-2127 Discovery (/.well-known/ai-catalog.json)         │
│               │ 2. Streamable HTTP MCP (/api/mcp) + _meta tokens             │
└───────────────┼──────────────────────────────────────────────────────────────┘
                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│ Node.js Workbench Server (server.mjs)                                        │
│  ┌──────────────────────────┐        ┌────────────────────────────────────┐  │
│  │ SEP-2127 Endpoints       │        │ Streamable HTTP MCP Endpoint       │  │
│  │ • /.well-known/ai-catalog│        │ • Read-only tools (auto-allowed)   │  │
│  │ • /mcp/server-card       │        │ • Mutating tools (verify + replay  │  │
│  └──────────────────────────┘        │   protection + idempotency key)    │  │
│                                      └────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Security & Reliability Invariants

| Capability | Implementation in Workbench | Invariant Enforced |
| :--- | :--- | :--- |
| **SEP-2127 Discovery** | Serves `/.well-known/ai-catalog.json`, `/mcp/server-card`, and `<link rel="mcp">` in `server.mjs` | Zero-config MCP endpoint discovery for browsers and external connectors |
| **One-Time Approval Tokens** | `issueApprovalToken` + `verifyApprovalToken` with `MemoryApprovalTokenStore` | Mutating tool calls (`restart_service`) fail closed unless bound to the exact tool name, argument hash, visitor ID, and unspent nonce |
| **Retry-Safe Idempotency** | Reads `app.tensorpass/idempotencyKey` from MCP `_meta` before state mutation | Duplicate retries caused by dropped connections return cached results without re-executing side effects |
| **Output & Injection Guards** | `checkToolResult` + salted envelope boundaries | Strips leaked secrets or internal markers from tool responses before they re-enter the model context |
| **Offline Harness Suite** | 6 deterministic `node:test` suites in `workbench.test.mjs` | Verifies multi-step tool loops, replay rejection, and guard stops in < 1s with zero network access |

---

## Quickstart

### Prerequisites
* **Node.js 26+** (required by `@tensorpass/aiconnect` engine constraints)
* **AI Wallet** browser extension ([Chrome](https://google.com) / [Firefox](https://mozilla.org)) or an **OpenRouter** account for live interactive testing

### Run Locally

```bash
git clone https://github.com
cd aiconnect-harness-workbench
npm install

# 1. Run the deterministic offline evaluation harness
npm test

# 2. Start the local MCP + Web Component workbench (http://localhost:7310)
npm start
```

### Try in Browser (Zero Setup)
Click **[Open in StackBlitz](https://stackblitz.com)** and pop the preview out into its own browser tab so `window.aiwallet` or OpenRouter sign-in can connect to the live MCP server.

---

## Offline Harness Evaluation (`workbench.test.mjs`)

The evaluation harness runs via Node's native test runner (`node --test`) and validates six core contracts without external API dependencies:

1. **SEP-2127 Catalog & Server Card Resolution:** Verifies `discoverMcpServer` resolves `application/mcp-server-card+json` entries and `streamable-http` remotes accurately.
2. **Approval Policy Gate (`ask` / `verify`):** Confirms read-only tools execute immediately while sensitive tools block until explicit approval is granted.
3. **Cryptographic Token Replay Rejection:** Verifies that presenting a valid `approvalToken` a second time—or with altered arguments—throws an `ApprovalTokenError` (`replayed` / `arguments_mismatch`).
4. **Idempotent Retry Deduplication:** Simulates duplicate transport deliveries carrying the same `app.tensorpass/idempotencyKey` and confirms single execution.
5. **Tool Output Guard Sanitization:** Injects simulated secret patterns / canary strings into tool output and asserts `checkToolResult` redacts or blocks them before model ingestion.
6. **Multi-Step `runConversation` Tool Loop:** Exercises a multi-turn tool-calling trajectory end-to-end with deterministic mock provider responses.

---

## Project Structure

```text
aiconnect-harness-workbench/
├── server.mjs           # HTTP server: static UI, SEP-2127 discovery endpoints & Streamable HTTP MCP
├── workbench.test.mjs   # 6 offline deterministic harness evaluation tests (node:test)
├── public/              # Frontend using @tensorpass/aiconnect-elements (<aiconnect-chat>)
├── package.json         # Dependencies (@tensorpass/aiconnect, @tensorpass/aiconnect-elements)
└── .github/workflows/   # CI pipeline running offline harness tests on every push
```

---

## Engineering Background & Related Work

Built by **Hemadri** ([`@rdxhemadri`](https://github.com/rdxhemadri))—focused on deterministic LLM harnesses, reproducible evaluation pipelines, and local-first AI infrastructure:
* **[Fake News Detection System](https://github.com):** Multi-stage claim verification pipeline with a local/BYOK model runtime, SSRF-safe scraping, HMAC audit trails, offline pytest suite, and PyPI/Docker releases.
