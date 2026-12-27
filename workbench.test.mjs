// Deterministic evaluation suite for the AI Connect Harness Workbench.
// Verifies SEP-2127 MCP Server Card discovery, schema-constrained execution,
// cryptographic one-time approval tokens (`verifyApprovalToken`), idempotency keys,
// output guard filtering, and multi-step `runConversation` loops offline.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  checkToolResult,
  decideApproval,
  discoverMcpServer,
  finalAnswer,
  McpToolSource,
  runConversation,
} from '@tensorpass/aiconnect';
import {
  APPROVAL_TOKEN_META,
  issueApprovalToken,
} from '@tensorpass/aiconnect/approval-token';
import {
  APPROVAL_SIGNING_KEY,
  createAppServer,
  GUARD_POLICY,
  IDEMPOTENCY_KEY_META,
} from './server.mjs';

let server;
let baseUrl;

before(async () => {
  server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('discoverMcpServer resolves /api/mcp from SEP-2127 /.well-known/ai-catalog.json', async () => {
  const discovered = await discoverMcpServer({ origin: baseUrl });
  assert.ok(discovered, 'Expected SEP-2127 catalog to resolve an MCP server');
  assert.equal(discovered.endpoint, `${baseUrl}/api/mcp`);
});

test('McpToolSource lists tools with JSON schemas and readOnly/destructive annotations', async () => {
  const source = new McpToolSource(`${baseUrl}/api/mcp`);
  const tools = await source.listTools();

  assert.equal(tools.length, 3);
  const inspect = tools.find((t) => t.name === 'inspect_service');
  const restart = tools.find((t) => t.name === 'restart_service');

  assert.equal(inspect.annotations?.readOnlyHint, true);
  assert.equal(restart.annotations?.destructiveHint, true);
  assert.deepEqual(restart.inputSchema.required, ['service', 'reason']);
});

test('decideApproval gates destructive tools behind verify/ask while auto-running readOnly tools', async () => {
  const source = new McpToolSource(`${baseUrl}/api/mcp`);
  const tools = await source.listTools();
  const inspect = tools.find((t) => t.name === 'inspect_service');
  const restart = tools.find((t) => t.name === 'restart_service');

  const readDecision = decideApproval({
    call: { id: 'c1', name: 'inspect_service', arguments: { service: 'worker-queue' } },
    tool: inspect,
    policy: { mode: 'auto' },
    approvedKinds: new Set(),
  });
  const verifyDecision = decideApproval({
    call: {
      id: 'c2',
      name: 'restart_service',
      arguments: { service: 'worker-queue', reason: 'High CPU' },
    },
    tool: restart,
    policy: {
      mode: 'auto',
      rules: [{ tool: 'restart_service', effect: 'verify' }],
    },
    approvedKinds: new Set(),
  });

  assert.deepEqual(readDecision, { verdict: 'run', reason: 'readOnly' });
  assert.deepEqual(verifyDecision, { verdict: 'verify', reason: 'rule' });
});

test('restart_service enforces single-use approval tokens and deduplicates retries via idempotencyKey', async () => {
  const args = { service: 'worker-queue', reason: 'High CPU saturation' };
  const token = issueApprovalToken(
    {
      toolName: 'restart_service',
      arguments: args,
      visitorId: 'operator-local',
      expiresAt: Date.now() + 60_000,
    },
    APPROVAL_SIGNING_KEY,
  );
  const idempotencyKey = 'idem-restart-001';

  const callMcp = async (meta) => {
    const res = await fetch(`${baseUrl}/api/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'restart_service', arguments: args, _meta: meta },
      }),
    });
    const text = await res.text();
    const dataLine = text.split('\n').find((line) => line.startsWith('data: '));
    return JSON.parse(dataLine ? dataLine.slice(6) : text).result;
  };

  // 1. Missing token is rejected
  const missingResult = await callMcp({});
  assert.equal(missingResult.isError, true);
  assert.match(missingResult.content[0].text, /Missing one-time approval token/);

  // 2. Valid one-time token succeeds
  const firstResult = await callMcp({
    [APPROVAL_TOKEN_META]: token,
    [IDEMPOTENCY_KEY_META]: idempotencyKey,
  });
  assert.equal(firstResult.isError, false);
  assert.match(firstResult.content[0].text, /"restarted":"worker-queue"/);

  // 3. Network retry with same idempotencyKey returns cached outcome cleanly
  const retryResult = await callMcp({
    [APPROVAL_TOKEN_META]: token,
    [IDEMPOTENCY_KEY_META]: idempotencyKey,
  });
  assert.equal(retryResult.isError, false);
  assert.equal(retryResult.content[0].text, firstResult.content[0].text);

  // 4. Replaying the same spent token with a new idempotencyKey is blocked
  const replayResult = await callMcp({
    [APPROVAL_TOKEN_META]: token,
    [IDEMPOTENCY_KEY_META]: 'idem-restart-002',
  });
  assert.equal(replayResult.isError, true);
  assert.match(replayResult.content[0].text, /replayed/);
});

test('runConversation executes a deterministic multi-step MCP tool loop with scripted wallet session', async () => {
  const source = new McpToolSource(`${baseUrl}/api/mcp`);
  const observedCalls = [];
  let turn = 0;

  const scriptedSession = {
    providerId: 'scripted-eval',
    model: 'deterministic-harness-v1',
    async chat(request) {
      turn += 1;
      if (turn === 1) {
        return {
          message: {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'call_1', name: 'inspect_service', arguments: { service: 'api-gateway' } }],
          },
          finishReason: 'toolCalls',
          model: 'deterministic-harness-v1',
        };
      }
      const toolMsg = request.messages.find((m) => m.role === 'tool');
      assert.ok(toolMsg && String(toolMsg.content).includes('api-gateway'));
      return {
        message: {
          role: 'assistant',
          content: 'api-gateway is healthy (28% CPU, 14ms p95 latency).',
        },
        finishReason: 'stop',
        model: 'deterministic-harness-v1',
      };
    },
  };

  const history = await runConversation({
    session: scriptedSession,
    tools: source,
    maxSteps: 4,
    messages: [{ role: 'user', content: 'Check api-gateway health' }],
    onToolCall: (call) => observedCalls.push(call.name),
  });

  assert.deepEqual(observedCalls, ['inspect_service']);
  const answer = finalAnswer(history);
  assert.equal(answer?.content, 'api-gateway is healthy (28% CPU, 14ms p95 latency).');
});

test('checkToolResult blocks leaked secrets and withheld markers before tool data reaches the model', () => {
  const clean = checkToolResult('{"status":"healthy"}', GUARD_POLICY);
  const leaked = checkToolResult('{"token":"sk-abcdefghijklmnopqrstuvwxyz1234"}', GUARD_POLICY);
  const withheld = checkToolResult('{"env":"INTERNAL_SECRET"}', GUARD_POLICY);

  assert.equal(clean.ok, true);
  assert.deepEqual(leaked, { ok: false, reason: 'denied', detail: 'sk-[a-zA-Z0-9]{20,}' });
  assert.deepEqual(withheld, { ok: false, reason: 'withheld' });
});
