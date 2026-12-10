import pc from 'picocolors';
import { loadCassette, saveCassette } from './cassette.js';
import { REDACTED_PLACEHOLDER, createRedactor } from './redactor.js';
import type {
  AuditFinding,
  AuditResult,
  Cassette,
  CassetteInteraction,
  InspectResult,
  InteractionProfile,
} from './types.js';
import { computeDiff } from './verifier.js';

export function estimateTokens(value: unknown): number {
  const json = JSON.stringify(value);
  if (!json) return 0;
  return Math.ceil(json.length / 4);
}

function getLabel(interaction: CassetteInteraction): string {
  const params = interaction.request.params;
  if (typeof params === 'object' && params !== null && !Array.isArray(params)) {
    if (typeof params['name'] === 'string') {
      return `${interaction.method} (${params['name']})`;
    }
    if (typeof params['uri'] === 'string') {
      return `${interaction.method} (${params['uri']})`;
    }
  }
  return interaction.method;
}

function countRedactedPlaceholders(value: unknown): number {
  if (typeof value === 'string') {
    let count = 0;
    let idx = value.indexOf(REDACTED_PLACEHOLDER);
    while (idx !== -1) {
      count++;
      idx = value.indexOf(REDACTED_PLACEHOLDER, idx + REDACTED_PLACEHOLDER.length);
    }
    return count;
  }
  if (Array.isArray(value)) {
    return value.reduce((sum, item) => sum + countRedactedPlaceholders(item), 0);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).reduce(
      (sum, entry) => sum + countRedactedPlaceholders(entry),
      0,
    );
  }
  return 0;
}

export function inspectCassette(
  cassette: Cassette,
  tokenBudget = 2000,
): InspectResult {
  const methodCounts: Record<string, number> = {};
  const toolCallCounts: Record<string, number> = {};
  const interactions: InteractionProfile[] = [];
  const bloatWarnings: InteractionProfile[] = [];
  const durations: number[] = [];

  let totalBytes = 0;
  let totalEstimatedTokens = 0;
  let toolsListTokens = 0;
  let redactedPlaceholderCount = 0;

  cassette.interactions.forEach((interaction, index) => {
    const label = getLabel(interaction);
    methodCounts[interaction.method] =
      (methodCounts[interaction.method] ?? 0) + 1;

    if (
      interaction.method === 'tools/call' &&
      typeof interaction.request.params === 'object' &&
      interaction.request.params !== null &&
      !Array.isArray(interaction.request.params)
    ) {
      const toolName = interaction.request.params['name'];
      if (typeof toolName === 'string') {
        toolCallCounts[toolName] = (toolCallCounts[toolName] ?? 0) + 1;
      }
    }

    const requestBytes = Buffer.byteLength(
      JSON.stringify(interaction.request),
      'utf8',
    );
    const responseBytes = Buffer.byteLength(
      JSON.stringify(interaction.response),
      'utf8',
    );
    const estimatedTokens =
      estimateTokens(interaction.request) + estimateTokens(interaction.response);

    if (interaction.method === 'tools/list') {
      toolsListTokens += estimateTokens(interaction.response);
    }

    redactedPlaceholderCount +=
      countRedactedPlaceholders(interaction.request) +
      countRedactedPlaceholders(interaction.response);

    totalBytes += requestBytes + responseBytes;
    totalEstimatedTokens += estimatedTokens;

    if (typeof interaction.durationMs === 'number') {
      durations.push(interaction.durationMs);
    }

    const overBudget = estimatedTokens > tokenBudget;
    const profile: InteractionProfile = {
      index,
      method: interaction.method,
      label,
      requestBytes,
      responseBytes,
      estimatedTokens,
      ...(interaction.durationMs !== undefined
        ? { durationMs: interaction.durationMs }
        : {}),
      overBudget,
    };
    interactions.push(profile);
    if (overBudget) {
      bloatWarnings.push(profile);
    }
  });

  let latencyStats: InspectResult['latencyStats'];
  if (durations.length > 0) {
    const sorted = [...durations].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, d) => acc + d, 0);
    const p95Idx = Math.min(
      sorted.length - 1,
      Math.floor(sorted.length * 0.95),
    );
    latencyStats = {
      count: sorted.length,
      minMs: sorted[0] ?? 0,
      avgMs: Math.round(sum / sorted.length),
      p95Ms: sorted[p95Idx] ?? 0,
      maxMs: sorted[sorted.length - 1] ?? 0,
    };
  }

  return {
    totalInteractions: cassette.interactions.length,
    methodCounts,
    toolCallCounts,
    totalBytes,
    totalEstimatedTokens,
    toolsListTokens,
    redactedPlaceholderCount,
    tokenBudget,
    bloatWarnings,
    ...(latencyStats ? { latencyStats } : {}),
    interactions,
  };
}

export function formatInspectReport(result: InspectResult): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(
    pc.bold(
      `mcp-vcr inspect (${result.totalInteractions} interactions, ~${result.totalEstimatedTokens} est. tokens)`,
    ),
  );
  lines.push('');

  lines.push(
    `  Total payload:      ${pc.cyan(`${result.totalBytes} bytes`)}`,
  );
  lines.push(
    `  tools/list budget:  ${pc.cyan(`~${result.toolsListTokens} tokens`)}`,
  );
  lines.push(
    `  Redacted values:    ${pc.green(String(result.redactedPlaceholderCount))}`,
  );
  if (result.latencyStats) {
    const l = result.latencyStats;
    lines.push(
      `  Recorded latency:   min=${l.minMs}ms avg=${l.avgMs}ms p95=${l.p95Ms}ms max=${l.maxMs}ms`,
    );
  }

  lines.push('');
  lines.push(pc.bold('  Interactions:'));
  for (const item of result.interactions) {
    const budgetTag = item.overBudget
      ? pc.yellow(` [OVER BUDGET >${result.tokenBudget}]`)
      : '';
    const latencyTag =
      item.durationMs !== undefined ? pc.dim(` (${item.durationMs}ms)`) : '';
    lines.push(
      `    ${pc.dim(`#${item.index + 1}`)} ${item.label.padEnd(36)} ~${String(item.estimatedTokens).padStart(5)} tok  ${pc.dim(`${item.requestBytes + item.responseBytes}B`)}${latencyTag}${budgetTag}`,
    );
  }

  if (result.bloatWarnings.length > 0) {
    lines.push('');
    lines.push(
      pc.yellow(
        `  Warning: ${result.bloatWarnings.length} interaction(s) exceed token budget (${result.tokenBudget} tokens).`,
      ),
    );
  } else {
    lines.push('');
    lines.push(
      pc.green(
        `  All interactions are within token budget (${result.tokenBudget} tokens).`,
      ),
    );
  }
  lines.push('');
  return lines.join('\n');
}

export function auditCassette(
  cassette: Cassette,
  extraRedactKeys: string[] = [],
): AuditResult {
  const combinedKeys = Array.from(
    new Set([...(cassette.meta.redactKeys ?? []), ...extraRedactKeys]),
  );
  const redactor = createRedactor(combinedKeys);
  const findings: AuditFinding[] = [];

  cassette.interactions.forEach((interaction, index) => {
    const label = getLabel(interaction);
    const redactedReq = redactor.redact(interaction.request);
    const redactedRes = redactor.redact(interaction.response);

    for (const diff of computeDiff(
      interaction.request,
      redactedReq,
      '$.request',
    )) {
      findings.push({
        interactionIndex: index,
        method: interaction.method,
        label,
        path: diff.path,
        kind: diff.kind,
      });
    }

    for (const diff of computeDiff(
      interaction.response,
      redactedRes,
      '$.response',
    )) {
      findings.push({
        interactionIndex: index,
        method: interaction.method,
        label,
        path: diff.path,
        kind: diff.kind,
      });
    }
  });

  return {
    clean: findings.length === 0,
    totalFindings: findings.length,
    findings,
  };
}

export function fixCassetteSecrets(
  cassettePath: string,
  extraRedactKeys: string[] = [],
): { fixedCount: number } {
  const cassette = loadCassette(cassettePath);
  const audit = auditCassette(cassette, extraRedactKeys);
  if (audit.clean) {
    return { fixedCount: 0 };
  }

  const combinedKeys = Array.from(
    new Set([...(cassette.meta.redactKeys ?? []), ...extraRedactKeys]),
  );
  const redactor = createRedactor(combinedKeys);
  cassette.interactions = cassette.interactions.map((item) => ({
    ...item,
    request: redactor.redact(item.request),
    response: redactor.redact(item.response),
  }));
  if (combinedKeys.length > 0) {
    cassette.meta.redactKeys = combinedKeys;
  }
  saveCassette(cassettePath, cassette);
  return { fixedCount: audit.totalFindings };
}

export function formatAuditReport(result: AuditResult): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(pc.bold('mcp-vcr audit (secret leak scan)'));
  lines.push('');

  if (result.clean) {
    lines.push(
      `  ${pc.green('CLEAN')} No unredacted secret patterns or sensitive keys found.`,
    );
  } else {
    for (const finding of result.findings) {
      lines.push(
        `  ${pc.red('LEAK')} ${pc.dim(`#${finding.interactionIndex + 1}`)} ${pc.bold(finding.label)} -> ${pc.yellow(finding.path)}`,
      );
    }
    lines.push('');
    lines.push(
      pc.red(
        `Found ${result.totalFindings} unredacted secret field(s). Re-run with --fix to redact in place.`,
      ),
    );
  }

  lines.push('');
  return lines.join('\n');
}
