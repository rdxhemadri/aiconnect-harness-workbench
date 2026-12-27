// Deterministic evaluation suite for the AI Connect Harness Workbench.
// Verifies MCP tool discovery, schema-constrained execution, approval policy gating,
// output guard filtering, and multi-step `runConversation` loops offline.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  checkToolResult,
  decideApproval,
  finalAnswer,
  McpToolSource,
  runConversation,
} from '@tensorpass/aiconnect';
import { createAppServer, GUARD_POLICY } from './server.mjs';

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

test('decideApproval auto-runs readOnly tools and gates destructive tools under ask/auto policy', async () => {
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
  const writeDecision = decideApproval({
    call: { id: 'c2', name: 'restart_service', arguments: { service: 'worker-queue', reason: 'High CPU' } },
    tool: restart,
    policy: { mode: 'ask' },
    approvedKinds: new Set(),
  });

  assert.deepEqual(readDecision, { verdict: 'run', reason: 'readOnly' });
  assert.deepEqual(writeDecision, { verdict: 'ask', reason: 'mode' });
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
            toolCalls: [{ id: 'call_1', name: 'inspect_service', arguments: { service: 'worker-queue' } }],
          },
          finishReason: 'toolCalls',
          model: 'deterministic-harness-v1',
        };
      }
      const toolMsg = request.messages.find((m) => m.role === 'tool');
      assert.ok(toolMsg && String(toolMsg.content).includes('degraded'));
      return {
        message: {
          role: 'assistant',
          content: 'worker-queue is currently degraded (91% CPU, 420ms p95 latency).',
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
    messages: [{ role: 'user', content: 'Check worker-queue health' }],
    onToolCall: (call) => observedCalls.push(call.name),
  });

  assert.deepEqual(observedCalls, ['inspect_service']);
  const answer = finalAnswer(history);
  assert.equal(answer?.content, 'worker-queue is currently degraded (91% CPU, 420ms p95 latency).');
});

test('checkToolResult blocks leaked secrets and withheld markers before tool data reaches the model', () => {
  const clean = checkToolResult('{"status":"healthy"}', GUARD_POLICY);
  const leaked = checkToolResult('{"token":"sk-abcdefghijklmnopqrstuvwxyz1234"}', GUARD_POLICY);
  const withheld = checkToolResult('{"env":"INTERNAL_SECRET"}', GUARD_POLICY);

  assert.equal(clean.ok, true);
  assert.deepEqual(leaked, { ok: false, reason: 'denied', detail: 'sk-[a-zA-Z0-9]{20,}' });
  assert.deepEqual(withheld, { ok: false, reason: 'withheld' });
});
