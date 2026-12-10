#!/usr/bin/env node
/**
 * Zero-dependency demo Streamable HTTP MCP server.
 * Implements the exact same tools, resources, and prompts as examples/demo-server.js.
 *
 * Flags:
 *   --port <n>  Port to listen on (default: 0 for ephemeral)
 *   --drift     Alters tool descriptions and get_weather output to simulate API drift
 */
import http from 'node:http';

const argv = process.argv.slice(2);
const hasDrift = argv.includes('--drift');
const portIndex = argv.indexOf('--port');
const requestedPort = portIndex !== -1 ? Number(argv[portIndex + 1] ?? 0) : 0;

const TOOLS = [
  {
    name: 'echo',
    description: 'Echoes back the provided message.',
    inputSchema: {
      type: 'object',
      properties: { message: { type: 'string' } },
      required: ['message'],
    },
  },
  {
    name: 'get_weather',
    description: hasDrift
      ? 'Returns live weather forecast (v2 schema).'
      : 'Returns deterministic weather data for a city.',
    inputSchema: {
      type: 'object',
      properties: {
        city: { type: 'string' },
        units: { type: 'string', enum: ['celsius', 'fahrenheit'] },
      },
      required: ['city'],
    },
  },
  {
    name: 'get_secret_status',
    description: 'Returns upstream auth status (used to demonstrate redaction).',
    inputSchema: {
      type: 'object',
      properties: { apiKey: { type: 'string' } },
      required: ['apiKey'],
    },
  },
];

function handleRpc(req) {
  const { id, method, params = {} } = req;
  if (id === undefined) return null;

  switch (method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: 'mcp-vcr-demo-server', version: '0.1.0' },
        },
      };
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    case 'tools/call': {
      const name = params.name;
      const toolArgs = params.arguments ?? {};
      if (name === 'echo') {
        const payload = { echoed: String(toolArgs.message ?? '') };
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
          },
        };
      }
      if (name === 'get_weather') {
        const city = String(toolArgs.city ?? 'Unknown');
        const units = String(toolArgs.units ?? 'celsius');
        const temp = hasDrift ? 29 : 22;
        const condition = hasDrift ? 'heatwave' : 'sunny';
        const payload = { city, units, temperature: temp, condition };
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `${city}: ${temp} (${condition})` }],
            structuredContent: payload,
          },
        };
      }
      if (name === 'get_secret_status') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: 'Authenticated with Bearer sk-demo-1234567890abcdef',
              },
            ],
            metadata: { token: 'sk-demo-1234567890abcdef', status: 'ok' },
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown tool: ${String(name)}` },
      };
    }
    case 'resources/list':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: 'demo://docs/readme',
              name: 'Demo Readme',
              mimeType: 'text/plain',
            },
          ],
        },
      };
    case 'resources/read':
      if (params.uri === 'demo://docs/readme') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri: 'demo://docs/readme',
                mimeType: 'text/plain',
                text: 'Welcome to mcp-vcr demo server!',
              },
            ],
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown resource: ${String(params.uri)}` },
      };
    case 'prompts/list':
      return {
        jsonrpc: '2.0',
        id,
        result: {
          prompts: [
            {
              name: 'summarize',
              description: 'Summarize a topic concisely.',
              arguments: [{ name: 'topic', required: true }],
            },
          ],
        },
      };
    case 'prompts/get':
      if (params.name === 'summarize') {
        const topic = String(params.arguments?.topic ?? 'general');
        return {
          jsonrpc: '2.0',
          id,
          result: {
            description: 'Summarize a topic concisely.',
            messages: [
              {
                role: 'user',
                content: {
                  type: 'text',
                  text: `Please summarize ${topic} in 3 bullet points.`,
                },
              },
            ],
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown prompt: ${String(params.name)}` },
      };
    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
  }
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }

  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }

  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const response = handleRpc(body);
      if (response === null) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'demo-http-session',
      });
      res.end(JSON.stringify(response));
    } catch (err) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32700,
            message: err instanceof Error ? err.message : 'Parse error',
          },
        }),
      );
    }
  });
});

server.listen(requestedPort, '127.0.0.1', () => {
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  process.stdout.write(`MCP_HTTP_READY http://127.0.0.1:${actualPort}\n`);
});
