// Stateless Streamable HTTP MCP server + web UI for the AI Connect Harness Workbench.
// Exposes SEP-2127 MCP Server Card discovery (`/.well-known/ai-catalog.json`),
// gates destructive actions with cryptographic one-time approval tokens (`verifyApprovalToken`)
// and idempotency keys (`IDEMPOTENCY_KEY_META`), and enforces `checkToolResult` output guards.

import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  AI_CATALOG_PATH,
  AI_CATALOG_TYPE,
  checkToolResult,
  SERVER_CARD_TYPE,
} from '@tensorpass/aiconnect';
import {
  APPROVAL_TOKEN_META,
  issueApprovalToken,
  MemoryApprovalTokenStore,
  verifyApprovalToken,
} from '@tensorpass/aiconnect/approval-token';

const PORT = Number(process.env.PORT ?? 7310);
export const IDEMPOTENCY_KEY_META = 'app.tensorpass/idempotencyKey';

export const APPROVAL_SIGNING_KEY = randomBytes(32);
export const APPROVAL_TOKEN_STORE = new MemoryApprovalTokenStore();
export const IDEMPOTENCY_CACHE = new Map();

export const GUARD_POLICY = {
  denyPatterns: [/sk-[a-zA-Z0-9]{20,}/, /Bearer\s+[a-zA-Z0-9._-]{20,}/],
  withholdPatterns: [/INTERNAL_SECRET/],
};

const SERVICES = new Map([
  ['api-gateway', { status: 'healthy', cpu: '28%', latencyMs: 14, replicas: 3 }],
  ['worker-queue', { status: 'degraded', cpu: '91%', latencyMs: 420, replicas: 2 }],
  ['vector-index', { status: 'healthy', cpu: '41%', latencyMs: 22, replicas: 4 }],
]);

const AUDIT_LOG = [];

export const WORKBENCH_TOOLS = [
  {
    name: 'inspect_service',
    description: 'Read live health, CPU, and p95 latency metrics for a named microservice.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        service: {
          type: 'string',
          enum: ['api-gateway', 'worker-queue', 'vector-index'],
          description: 'Service identifier to inspect.',
        },
      },
      required: ['service'],
      additionalProperties: false,
    },
  },
  {
    name: 'restart_service',
    description:
      'Perform a rolling restart of a degraded microservice. Requires operator approval and a one-time approval token.',
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        service: {
          type: 'string',
          enum: ['api-gateway', 'worker-queue', 'vector-index'],
          description: 'Service identifier to restart.',
        },
        reason: {
          type: 'string',
          minLength: 5,
          description: 'Short operational reason for the restart.',
        },
      },
      required: ['service', 'reason'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_audit_log',
    description: 'Return recent deterministic tool execution traces recorded by the sandbox.',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          minimum: 1,
          maximum: 20,
          description: 'Maximum number of recent entries to return.',
        },
      },
      additionalProperties: false,
    },
  },
];

export function buildServerCard(origin) {
  return {
    name: 'aiconnect-harness-workbench',
    title: 'AI Connect Harness Workbench',
    description: 'Deterministic MCP tool-loop sandbox with approval tokens and output guards.',
    remotes: [
      {
        type: 'streamable-http',
        url: `${origin}/api/mcp`,
      },
    ],
  };
}

export async function executeTool(name, args = {}, extra = {}) {
  const meta = extra._meta ?? {};
  const idempotencyKey =
    typeof meta[IDEMPOTENCY_KEY_META] === 'string' ? meta[IDEMPOTENCY_KEY_META] : undefined;

  if (idempotencyKey && IDEMPOTENCY_CACHE.has(idempotencyKey)) {
    return IDEMPOTENCY_CACHE.get(idempotencyKey);
  }

  if (name === 'inspect_service') {
    const metrics = SERVICES.get(args.service);
    if (!metrics) {
      return { isError: true, text: `Unknown service: ${String(args.service)}` };
    }
    const payload = JSON.stringify({ service: args.service, ...metrics });
    AUDIT_LOG.push({ ts: new Date().toISOString(), tool: name, args, ok: true });
    return { isError: false, text: payload };
  }

  if (name === 'restart_service') {
    const metrics = SERVICES.get(args.service);
    if (!metrics) {
      return { isError: true, text: `Unknown service: ${String(args.service)}` };
    }

    const token = typeof meta[APPROVAL_TOKEN_META] === 'string' ? meta[APPROVAL_TOKEN_META] : '';
    const visitorId = typeof meta.visitorId === 'string' ? meta.visitorId : 'operator-local';
    if (!token) {
      return {
        isError: true,
        text: 'Missing one-time approval token (app.tensorpass/approvalToken) for restart_service.',
      };
    }

    try {
      await verifyApprovalToken(
        token,
        { toolName: 'restart_service', arguments: args, visitorId },
        { key: APPROVAL_SIGNING_KEY, store: APPROVAL_TOKEN_STORE },
      );
    } catch (err) {
      return {
        isError: true,
        text: `Approval token rejected (${err?.reason ?? 'invalid'}): ${err.message}`,
      };
    }

    const updated = { status: 'healthy', cpu: '24%', latencyMs: 18, replicas: metrics.replicas };
    SERVICES.set(args.service, updated);
    const payload = JSON.stringify({
      restarted: args.service,
      reason: args.reason,
      idempotencyKey: idempotencyKey ?? null,
      current: updated,
    });
    const outcome = { isError: false, text: payload };
    if (idempotencyKey) {
      IDEMPOTENCY_CACHE.set(idempotencyKey, outcome);
    }
    AUDIT_LOG.push({
      ts: new Date().toISOString(),
      tool: name,
      args,
      idempotencyKey: idempotencyKey ?? null,
      ok: true,
    });
    return outcome;
  }

  if (name === 'read_audit_log') {
    const limit = typeof args.limit === 'number' ? Math.min(20, Math.max(1, args.limit)) : 10;
    return { isError: false, text: JSON.stringify(AUDIT_LOG.slice(-limit)) };
  }

  return { isError: true, text: `Unknown tool: ${name}` };
}

export function createWorkbenchMcpServer() {
  const server = new Server(
    { name: 'aiconnect-harness-workbench', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: WORKBENCH_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const outcome = await executeTool(params.name, params.arguments ?? {}, { _meta: params._meta });
    const verdict = checkToolResult(outcome.text, GUARD_POLICY);
    if (!verdict.ok) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Blocked by output guard (${verdict.reason})` }],
      };
    }
    return {
      isError: outcome.isError,
      content: [{ type: 'text', text: outcome.text }],
    };
  });

  return server;
}

export function createAppServer() {
  return createServer(async (request, response) => {
    const host = request.headers.host ?? `localhost:${PORT}`;
    const origin = `http://${host}`;
    const { pathname } = new URL(request.url ?? '/', origin);

    if (pathname === '/mcp/server-card') {
      response
        .writeHead(200, { 'content-type': `${SERVER_CARD_TYPE}; charset=utf-8` })
        .end(JSON.stringify(buildServerCard(origin)));
      return;
    }

    if (pathname === AI_CATALOG_PATH) {
      response.writeHead(200, { 'content-type': `${AI_CATALOG_TYPE}; charset=utf-8` }).end(
        JSON.stringify({
          entries: [
            {
              type: SERVER_CARD_TYPE,
              url: `${origin}/mcp/server-card`,
            },
          ],
        }),
      );
      return;
    }

    if (pathname === '/api/verify-action' && request.method === 'POST') {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw || '{}');
      const token = issueApprovalToken(
        {
          toolName: body.toolName,
          arguments: body.arguments ?? {},
          visitorId: body.visitorId ?? 'operator-local',
          expiresAt: Date.now() + 5 * 60_000,
        },
        APPROVAL_SIGNING_KEY,
      );
      response
        .writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        .end(JSON.stringify({ approvalToken: token }));
      return;
    }

    if (pathname === '/api/mcp') {
      if (request.method !== 'POST') {
        response.writeHead(405, { allow: 'POST' }).end();
        return;
      }
      const server = createWorkbenchMcpServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      response.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(request, response);
      return;
    }

    if (pathname === '/api/traces') {
      response
        .writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        .end(JSON.stringify({ services: Object.fromEntries(SERVICES), auditLog: AUDIT_LOG }));
      return;
    }

    const html = await readFile(new URL('./public/index.html', import.meta.url));
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createAppServer().listen(PORT, () => {
    console.log(`AI Connect Harness Workbench running at http://localhost:${PORT}`);
  });
}
