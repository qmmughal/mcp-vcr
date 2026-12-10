import pc from 'picocolors';
import type {
  Cassette,
  CassetteInteraction,
  SchemaIssue,
  SchemaValidationResult,
} from './types.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getLabel(interaction: CassetteInteraction): string {
  const params = interaction.request.params;
  if (isRecord(params)) {
    if (typeof params['name'] === 'string') {
      return `${interaction.method} (${params['name']})`;
    }
    if (typeof params['uri'] === 'string') {
      return `${interaction.method} (${params['uri']})`;
    }
  }
  return interaction.method;
}

const VALID_CONTENT_TYPES = new Set([
  'text',
  'image',
  'audio',
  'resource',
  'resource_link',
]);

export function validateInteractionSchema(
  interaction: CassetteInteraction,
  index: number,
): SchemaIssue[] {
  const issues: SchemaIssue[] = [];
  const label = getLabel(interaction);
  const method = interaction.method;

  const push = (
    severity: 'error' | 'warning',
    path: string,
    message: string,
  ) => {
    issues.push({
      interactionIndex: index,
      method,
      label,
      severity,
      path,
      message,
    });
  };

  if (interaction.request.jsonrpc !== '2.0') {
    push('error', '$.request.jsonrpc', 'Expected jsonrpc to equal "2.0".');
  }
  if (interaction.response.jsonrpc !== '2.0') {
    push('error', '$.response.jsonrpc', 'Expected jsonrpc to equal "2.0".');
  }

  const hasResult = 'result' in interaction.response;
  const hasError = 'error' in interaction.response;
  if (hasResult === hasError) {
    push(
      'error',
      '$.response',
      'JSON-RPC response must contain either "result" or "error", never both or neither.',
    );
    return issues;
  }

  if ('error' in interaction.response) {
    const errObj = interaction.response.error;
    if (!isRecord(errObj) || typeof errObj['code'] !== 'number' || typeof errObj['message'] !== 'string') {
      push('error', '$.response.error', 'JSON-RPC error must include numeric "code" and string "message".');
    }
    return issues;
  }

  const result = interaction.response.result;
  if (!isRecord(result)) {
    push('error', '$.response.result', 'MCP response result must be an object.');
    return issues;
  }

  switch (method) {
    case 'initialize': {
      if (typeof result['protocolVersion'] !== 'string' || !result['protocolVersion']) {
        push('error', '$.result.protocolVersion', 'initialize result must include string "protocolVersion".');
      }
      if (!isRecord(result['capabilities'])) {
        push('error', '$.result.capabilities', 'initialize result must include object "capabilities".');
      }
      if (!isRecord(result['serverInfo']) || typeof result['serverInfo']['name'] !== 'string') {
        push('error', '$.result.serverInfo.name', 'initialize result must include "serverInfo.name".');
      }
      break;
    }

    case 'tools/list': {
      const tools = result['tools'];
      if (!Array.isArray(tools)) {
        push('error', '$.result.tools', 'tools/list result must contain a "tools" array.');
        break;
      }
      tools.forEach((tool, toolIdx) => {
        const base = `$.result.tools[${toolIdx}]`;
        if (!isRecord(tool)) {
          push('error', base, 'Tool definition must be an object.');
          return;
        }
        if (typeof tool['name'] !== 'string' || tool['name'].length === 0) {
          push('error', `${base}.name`, 'Tool must have a non-empty string "name".');
        }
        if (typeof tool['description'] !== 'string' || tool['description'].trim().length === 0) {
          push('warning', `${base}.description`, 'Tool is missing a non-empty "description" for LLM discovery.');
        }
        const schema = tool['inputSchema'];
        if (!isRecord(schema)) {
          push('error', `${base}.inputSchema`, 'Tool must define an object "inputSchema".');
        } else {
          if (schema['type'] !== 'object') {
            push('error', `${base}.inputSchema.type`, 'Tool inputSchema.type must be "object" per MCP spec.');
          }
          if (schema['properties'] !== undefined && !isRecord(schema['properties'])) {
            push('error', `${base}.inputSchema.properties`, 'inputSchema.properties must be an object.');
          }
          if (schema['required'] !== undefined) {
            if (!Array.isArray(schema['required']) || !schema['required'].every((r) => typeof r === 'string')) {
              push('error', `${base}.inputSchema.required`, 'inputSchema.required must be an array of strings.');
            } else if (isRecord(schema['properties'])) {
              const props = schema['properties'];
              for (const reqField of schema['required']) {
                if (!Object.prototype.hasOwnProperty.call(props, reqField)) {
                  push('warning', `${base}.inputSchema.required`, `Required field "${reqField}" is not defined in inputSchema.properties.`);
                }
              }
            }
          }
        }
      });
      break;
    }

    case 'tools/call': {
      const content = result['content'];
      if (!Array.isArray(content)) {
        push('error', '$.result.content', 'tools/call result must include a "content" array.');
        break;
      }
      content.forEach((block, blockIdx) => {
        const base = `$.result.content[${blockIdx}]`;
        if (!isRecord(block)) {
          push('error', base, 'Content item must be an object.');
          return;
        }
        const blockType = block['type'];
        if (typeof blockType !== 'string' || !VALID_CONTENT_TYPES.has(blockType)) {
          push('error', `${base}.type`, `Invalid content block type "${String(blockType)}".`);
          return;
        }
        if (blockType === 'text' && typeof block['text'] !== 'string') {
          push('error', `${base}.text`, 'Text content block must include string "text".');
        }
        if ((blockType === 'image' || blockType === 'audio') && (typeof block['data'] !== 'string' || typeof block['mimeType'] !== 'string')) {
          push('error', base, `${blockType} content block must include "data" and "mimeType" strings.`);
        }
        if (blockType === 'resource' && !isRecord(block['resource'])) {
          push('error', `${base}.resource`, 'Embedded resource block must include a "resource" object.');
        }
      });
      break;
    }

    case 'resources/list': {
      const resources = result['resources'];
      if (!Array.isArray(resources)) {
        push('error', '$.result.resources', 'resources/list result must include a "resources" array.');
        break;
      }
      resources.forEach((res, idx) => {
        const base = `$.result.resources[${idx}]`;
        if (!isRecord(res) || typeof res['uri'] !== 'string' || typeof res['name'] !== 'string') {
          push('error', base, 'Resource entry must include string "uri" and "name".');
        }
      });
      break;
    }

    case 'resources/read': {
      const contents = result['contents'];
      if (!Array.isArray(contents)) {
        push('error', '$.result.contents', 'resources/read result must include a "contents" array.');
        break;
      }
      contents.forEach((item, idx) => {
        const base = `$.result.contents[${idx}]`;
        if (!isRecord(item) || typeof item['uri'] !== 'string') {
          push('error', base, 'Resource content entry must include string "uri".');
        } else if (typeof item['text'] !== 'string' && typeof item['blob'] !== 'string') {
          push('error', base, 'Resource content entry must include either "text" or "blob".');
        }
      });
      break;
    }

    case 'prompts/list': {
      const prompts = result['prompts'];
      if (!Array.isArray(prompts)) {
        push('error', '$.result.prompts', 'prompts/list result must include a "prompts" array.');
        break;
      }
      prompts.forEach((prompt, idx) => {
        const base = `$.result.prompts[${idx}]`;
        if (!isRecord(prompt) || typeof prompt['name'] !== 'string') {
          push('error', base, 'Prompt entry must include string "name".');
        }
      });
      break;
    }

    case 'prompts/get': {
      const messages = result['messages'];
      if (!Array.isArray(messages)) {
        push('error', '$.result.messages', 'prompts/get result must include a "messages" array.');
        break;
      }
      messages.forEach((msg, idx) => {
        const base = `$.result.messages[${idx}]`;
        if (!isRecord(msg) || (msg['role'] !== 'user' && msg['role'] !== 'assistant') || !isRecord(msg['content'])) {
          push('error', base, 'Prompt message must include role ("user" | "assistant") and object "content".');
        }
      });
      break;
    }

    default:
      break;
  }

  return issues;
}

export function validateCassetteSchema(
  cassette: Cassette,
): SchemaValidationResult {
  const issues: SchemaIssue[] = [];
  cassette.interactions.forEach((interaction, index) => {
    issues.push(...validateInteractionSchema(interaction, index));
  });

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    valid: errorCount === 0,
    totalInteractions: cassette.interactions.length,
    errorCount,
    warningCount,
    issues,
  };
}

export function formatSchemaReport(result: SchemaValidationResult): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(
    pc.bold(
      `mcp-vcr lint (${result.totalInteractions} interactions)`,
    ),
  );
  lines.push('');

  if (result.issues.length === 0) {
    lines.push(
      `  ${pc.green('PASS')} All ${result.totalInteractions} interactions conform to the MCP JSON-RPC 2.0 specification.`,
    );
  } else {
    for (const issue of result.issues) {
      const tag =
        issue.severity === 'error' ? pc.red('ERROR') : pc.yellow('WARN ');
      lines.push(
        `  ${tag} ${pc.dim(`#${issue.interactionIndex + 1}`)} ${pc.bold(issue.label)} ${pc.cyan(issue.path)}`,
      );
      lines.push(`        ${issue.message}`);
    }
  }

  lines.push('');
  const summary = result.valid
    ? pc.green(
        `Schema valid (${result.errorCount} errors, ${result.warningCount} warnings).`,
      )
    : pc.red(
        `Schema validation failed (${result.errorCount} errors, ${result.warningCount} warnings).`,
      );
  lines.push(summary);
  lines.push('');

  return lines.join('\n');
}
