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

export function formatVerifyHtml(result: VerifyResult): string {
  const esc = escapeXml;
  const statusClass = result.exitCode === 0 ? 'badge-pass' : 'badge-fail';
  const statusTitle =
    result.exitCode === 0
      ? `All ${result.passed}/${result.total} interactions matched`
      : `Drift detected (${result.drifted}/${result.total} failed)`;

  const rows = result.results
    .map((item) => {
      const badge = item.passed
        ? '<span class="pill ok">PASS</span>'
        : '<span class="pill err">FAIL</span>';
      const detail = esc(summarizeDiff(item.diffs, item.error));
      return `<tr><td>${item.index + 1}</td><td><code>${esc(item.label)}</code></td><td>${badge}</td><td>${detail}</td></tr>`;
    })
    .join('\n      ');

  const diffCards = result.results
    .filter((r) => !r.passed)
    .map((item) => {
      const errBlock = item.error
        ? `<div class="diff-err">Error: ${esc(item.error)}</div>`
        : '';
      const diffLines = item.diffs
        .map((d) => {
          const exp =
            d.kind !== 'extra_key'
              ? `<div class="diff-exp">- expected: ${esc(JSON.stringify(d.expected))}</div>`
              : '';
          const act =
            d.kind !== 'missing_key'
              ? `<div class="diff-act">+ actual:   ${esc(JSON.stringify(d.actual))}</div>`
              : '';
          return `<div class="diff-entry"><div class="diff-path">${esc(d.path)} <span>[${esc(d.kind)}]</span></div>${exp}${act}</div>`;
        })
        .join('');
      return `<div class="card"><div class="card-h">#${item.index + 1} ${esc(item.label)}</div>${errBlock}${diffLines}</div>`;
    })
    .join('\n  ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>mcp-vcr Drift Report</title>
  <style>
    :root { color-scheme: dark; --bg:#0d1117; --panel:#161b22; --border:#30363d; --fg:#e6edf3; --muted:#8b949e; --green:#3fb950; --red:#f85149; --yellow:#d29922; }
    body { margin:0; padding:28px; font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif; background:var(--bg); color:var(--fg); }
    .wrap { max-width:980px; margin:0 auto; }
    h1 { margin:0 0 8px; font-size:22px; }
    .summary { display:flex; gap:12px; align-items:center; margin-bottom:20px; flex-wrap:wrap; }
    .badge-pass { color:var(--green); font-weight:700; }
    .badge-fail { color:var(--red); font-weight:700; }
    table { width:100%; border-collapse:collapse; background:var(--panel); border:1px solid var(--border); border-radius:8px; overflow:hidden; margin-bottom:22px; }
    th, td { text-align:left; padding:10px 12px; border-bottom:1px solid var(--border); font-size:13px; }
    th { color:var(--muted); font-weight:600; background:#1c2128; }
    .pill { padding:2px 8px; border-radius:999px; font-size:11px; font-weight:700; border:1px solid; }
    .pill.ok { color:var(--green); border-color:var(--green); }
    .pill.err { color:var(--red); border-color:var(--red); }
    .card { background:var(--panel); border:1px solid var(--border); border-radius:8px; margin-bottom:14px; overflow:hidden; }
    .card-h { padding:10px 14px; font-weight:700; font-size:13px; border-bottom:1px solid var(--border); background:#1c2128; }
    .diff-entry { padding:10px 14px; border-bottom:1px solid var(--border); font-family:ui-monospace,Consolas,monospace; font-size:12px; }
    .diff-path { color:var(--yellow); margin-bottom:4px; }
    .diff-exp { color:var(--red); }
    .diff-act { color:var(--green); }
    .diff-err { padding:10px 14px; color:var(--red); font-family:monospace; font-size:12px; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>mcp-vcr Verification Report</h1>
    <div class="summary"><span class="${statusClass}">${esc(statusTitle)}</span><span>Total: ${result.total} | Passed: ${result.passed} | Drifted: ${result.drifted}</span></div>
    <table>
      <thead><tr><th>#</th><th>Interaction</th><th>Status</th><th>Details</th></tr></thead>
      <tbody>
      ${rows}
      </tbody>
    </table>
    ${diffCards}
  </div>
</body>
</html>
`;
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
    case 'html':
      rendered = formatVerifyHtml(result);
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
