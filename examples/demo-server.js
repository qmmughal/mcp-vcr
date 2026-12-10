#!/usr/bin/env node
/**
 * Zero-dependency demo MCP server over stdio (newline-delimited JSON-RPC 2.0).
 *
 * Flags:
 *   --drift     Alters tool descriptions and get_weather output to simulate API drift
 *   --volatile  Includes a volatile timestamp field in tool responses
 */
import readline from 'node:readline';

const args = new Set(process.argv.slice(2));
const hasDrift = args.has('--drift');
const hasVolatile = args.has('--volatile');

const TOOLS = [
  {
    name: 'echo',
    description: 'Echoes back the provided message.',
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string' },
      },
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
      properties: {
        apiKey: { type: 'string' },
      },
      required: ['apiKey'],
    },
  },
];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handleRequest(req) {
  const { id, method, params = {} } = req;

  if (id === undefined) {
    // JSON-RPC notifications (e.g. notifications/initialized) do not receive responses.
    return;
  }

  switch (method) {
    case 'initialize': {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: {
            tools: {},
            resources: {},
            prompts: {},
          },
          serverInfo: {
            name: 'mcp-vcr-demo-server',
            version: '0.1.0',
          },
        },
      });
      return;
    }

    case 'tools/list': {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          tools: TOOLS,
        },
      });
      return;
    }

    case 'tools/call': {
      const name = params.name;
      const toolArgs = params.arguments ?? {};

      if (name === 'echo') {
        const payload = {
          echoed: String(toolArgs.message ?? ''),
          ...(hasVolatile ? { timestamp: new Date().toISOString() } : {}),
        };
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            structuredContent: payload,
          },
        });
        return;
      }

      if (name === 'get_weather') {
        const city = String(toolArgs.city ?? 'Unknown');
        const units = String(toolArgs.units ?? 'celsius');
        const temp = hasDrift ? 29 : 22;
        const condition = hasDrift ? 'heatwave' : 'sunny';
        const payload = {
          city,
          units,
          temperature: temp,
          condition,
          ...(hasVolatile ? { timestamp: new Date().toISOString() } : {}),
        };
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: `${city}: ${temp} (${condition})`,
              },
            ],
            structuredContent: payload,
          },
        });
        return;
      }

      if (name === 'get_secret_status') {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: 'Authenticated with Bearer sk-demo-1234567890abcdef',
              },
            ],
            metadata: {
              token: 'sk-demo-1234567890abcdef',
              status: 'ok',
            },
          },
        });
        return;
      }

      send({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32602,
          message: `Unknown tool: ${String(name)}`,
        },
      });
      return;
    }

    case 'resources/list': {
      send({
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
      });
      return;
    }

    case 'resources/read': {
      if (params.uri === 'demo://docs/readme') {
        send({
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
        });
        return;
      }
      send({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32602,
          message: `Unknown resource: ${String(params.uri)}`,
        },
      });
      return;
    }

    case 'prompts/list': {
      send({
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
      });
      return;
    }

    case 'prompts/get': {
      if (params.name === 'summarize') {
        const topic = String(params.arguments?.topic ?? 'general');
        send({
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
        });
        return;
      }
      send({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32602,
          message: `Unknown prompt: ${String(params.name)}`,
        },
      });
      return;
    }

    default: {
      send({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32601,
          message: `Method not found: ${method}`,
        },
      });
    }
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    handleRequest(req);
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32700,
        message: err instanceof Error ? err.message : 'Parse error',
      },
    });
  }
});
