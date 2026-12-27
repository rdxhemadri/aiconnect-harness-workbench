// Stateless Streamable HTTP MCP server + web UI for the AI Connect Harness Workbench.
// Exposes three operational tools with explicit permission annotations (`readOnlyHint`, `destructiveHint`)
// and enforces `checkToolResult` output guards before returning data to the browser loop.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { checkToolResult } from '@tensorpass/aiconnect';

const PORT = Number(process.env.PORT ?? 7310);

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
    description: 'Perform a rolling restart of a degraded microservice. Requires operator approval.',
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

export function executeTool(name, args = {}) {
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
    const updated = { status: 'healthy', cpu: '24%', latencyMs: 18, replicas: metrics.replicas };
    SERVICES.set(args.service, updated);
    const payload = JSON.stringify({
      restarted: args.service,
      reason: args.reason,
      current: updated,
    });
    AUDIT_LOG.push({ ts: new Date().toISOString(), tool: name, args, ok: true });
    return { isError: false, text: payload };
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
    const outcome = executeTool(params.name, params.arguments ?? {});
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
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');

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
