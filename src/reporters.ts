import fs from 'node:fs';
import path from 'node:path';
import type { Writable } from 'node:stream';
import type { DiffEntry, ReportFormat, VerifyResult } from './types.js';

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function summarizeDiff(diffs: DiffEntry[], error?: string): string {
  if (error) return error;
  if (diffs.length === 0) return 'Match';
  return `${diffs.length} diff${diffs.length === 1 ? '' : 's'} (${diffs[0]?.path ?? '$'})`;
}

export function formatVerifyMarkdown(result: VerifyResult): string {
  const lines: string[] = [];
  const headline =
    result.exitCode === 0
      ? `### mcp-vcr verify: All ${result.passed}/${result.total} interactions matched`
      : `### mcp-vcr verify: Drift detected (${result.drifted}/${result.total} failed)`;

  lines.push(headline);
  lines.push('');
  lines.push('| # | Interaction | Status | Details |');
  lines.push('| --- | --- | --- | --- |');

  for (const item of result.results) {
    const status = item.passed ? 'PASS' : 'FAIL';
    const details = summarizeDiff(item.diffs, item.error).replace(/\|/g, '\\|');
    lines.push(
      `| ${item.index + 1} | \`${item.label}\` | ${status} | ${details} |`,
    );
  }

  const failedItems = result.results.filter((r) => !r.passed);
  if (failedItems.length > 0) {
    lines.push('');
    lines.push('<details>');
    lines.push('<summary>View Drift Diffs</summary>');
    lines.push('');
    lines.push('```diff');
    for (const item of failedItems) {
      lines.push(`# ${item.index + 1}. ${item.label}`);
      if (item.error) {
        lines.push(`! Error: ${item.error}`);
      }
      for (const diff of item.diffs) {
        lines.push(`@ ${diff.path} [${diff.kind}]`);
        if (diff.kind !== 'extra_key') {
          lines.push(`- expected: ${JSON.stringify(diff.expected)}`);
        }
        if (diff.kind !== 'missing_key') {
          lines.push(`+ actual:   ${JSON.stringify(diff.actual)}`);
        }
      }
    }
    lines.push('```');
    lines.push('');
    lines.push('</details>');
  }

  lines.push('');
  return `${lines.join('\n')}\n`;
}

export function formatVerifyJunit(result: VerifyResult): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    `<testsuites tests="${result.total}" failures="${result.drifted}">`,
  );
  lines.push(
    `  <testsuite name="mcp-vcr verify" tests="${result.total}" failures="${result.drifted}">`,
  );

  for (const item of result.results) {
    const name = escapeXml(`#${item.index + 1} ${item.label}`);
    const classname = escapeXml(item.method);
    if (item.passed) {
      lines.push(`    <testcase classname="${classname}" name="${name}" />`);
    } else {
      const summary = escapeXml(summarizeDiff(item.diffs, item.error));
      const detailLines = [
        item.error ? `Error: ${item.error}` : '',
        ...item.diffs.map(
          (d) =>
            `${d.path} [${d.kind}] expected=${JSON.stringify(d.expected)} actual=${JSON.stringify(d.actual)}`,
        ),
      ].filter(Boolean);
      const body = escapeXml(detailLines.join('\n'));
      lines.push(`    <testcase classname="${classname}" name="${name}">`);
      lines.push(`      <failure message="${summary}">${body}</failure>`);
      lines.push('    </testcase>');
    }
  }

  lines.push('  </testsuite>');
  lines.push('</testsuites>');
  return `${lines.join('\n')}\n`;
}

export function formatVerifyJson(result: VerifyResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}

export function writeVerifyReport(
  result: VerifyResult,
  options: {
    format?: ReportFormat;
    reportFile?: string;
    githubSummary?: boolean;
    output: Writable;
    textFormatter: (res: VerifyResult) => string;
  },
): void {
  const format = options.format ?? 'text';

  let rendered: string;
  switch (format) {
    case 'markdown':
      rendered = formatVerifyMarkdown(result);
      break;
    case 'junit':
      rendered = formatVerifyJunit(result);
      break;
    case 'json':
      rendered = formatVerifyJson(result);
      break;
    case 'text':
    default:
      rendered = options.textFormatter(result);
      break;
  }

  options.output.write(rendered);

  if (options.reportFile) {
    const resolved = path.resolve(options.reportFile);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, rendered, 'utf8');
  }

  if (options.githubSummary && process.env['GITHUB_STEP_SUMMARY']) {
    const md =
      format === 'markdown' ? rendered : formatVerifyMarkdown(result);
    fs.appendFileSync(process.env['GITHUB_STEP_SUMMARY'], md, 'utf8');
  }
}
