import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { loadCassette } from './cassette.js';
import { inspectCassette } from './inspector.js';
import { validateCassetteSchema } from './schema-validator.js';
import { computeDiff, stripIgnoredFields } from './verifier.js';

export interface UiServerOptions {
  cassettePath: string;
  comparePath?: string;
  port?: number;
}

export interface UiServerHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

function renderHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>mcp-vcr Cassette Inspector</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0d1117;
      --panel: #161b22;
      --border: #30363d;
      --fg: #e6edf3;
      --muted: #8b949e;
      --accent: #58a6ff;
      --green: #3fb950;
      --red: #f85149;
      --yellow: #d29922;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif;
      background: var(--bg);
      color: var(--fg);
      display: flex;
      flex-direction: column;
      height: 100vh;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 18px;
      background: var(--panel);
      border-bottom: 1px solid var(--border);
      gap: 12px;
    }
    .brand { font-weight: 700; font-size: 15px; display: flex; align-items: center; gap: 10px; }
    .pills { display: flex; gap: 8px; flex-wrap: wrap; font-size: 12px; }
    .pill {
      padding: 3px 9px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: #21262d;
      color: var(--fg);
    }
    .pill.ok { border-color: var(--green); color: var(--green); }
    .pill.warn { border-color: var(--yellow); color: var(--yellow); }
    .pill.err { border-color: var(--red); color: var(--red); }
    .layout {
      display: grid;
      grid-template-columns: 320px 1fr;
      flex: 1;
      min-height: 0;
    }
    aside {
      border-right: 1px solid var(--border);
      background: var(--panel);
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    .search-box {
      padding: 10px;
      border-bottom: 1px solid var(--border);
    }
    input[type="search"] {
      width: 100%;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--fg);
      font-size: 13px;
    }
    .list { overflow-y: auto; flex: 1; }
    .item {
      padding: 10px 12px;
      border-bottom: 1px solid var(--border);
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .item:hover { background: #1f2630; }
    .item.active { background: #1c2d42; border-left: 3px solid var(--accent); }
    .item-title { font-size: 13px; font-weight: 600; word-break: break-word; }
    .item-meta { font-size: 11px; color: var(--muted); }
    main {
      padding: 18px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .tabs { display: flex; gap: 8px; }
    .tab {
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--panel);
      color: var(--fg);
      cursor: pointer;
      font-size: 13px;
    }
    .tab.active { background: var(--accent); color: #0d1117; font-weight: 600; border-color: var(--accent); }
    .grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
    }
    .card-header {
      padding: 8px 12px;
      font-size: 12px;
      font-weight: 600;
      color: var(--muted);
      border-bottom: 1px solid var(--border);
      display: flex;
      justify-content: space-between;
    }
    pre {
      margin: 0;
      padding: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      line-height: 1.5;
      overflow-x: auto;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .redacted {
      background: rgba(210, 153, 34, 0.2);
      color: var(--yellow);
      padding: 1px 4px;
      border-radius: 4px;
      font-weight: 600;
    }
    .diff-row { padding: 10px 12px; border-bottom: 1px solid var(--border); font-family: monospace; font-size: 12px; }
    .diff-exp { color: var(--red); }
    .diff-act { color: var(--green); }
  </style>
</head>
<body>
  <header>
    <div class="brand">mcp-vcr <span style="color:var(--muted);font-weight:400;">Cassette Inspector</span></div>
    <div class="pills" id="summary-pills">Loading...</div>
  </header>
  <div class="layout">
    <aside>
      <div class="search-box">
        <input id="search" type="search" placeholder="Filter by method, tool, or payload..." />
      </div>
      <div class="list" id="interaction-list"></div>
    </aside>
    <main>
      <div class="tabs">
        <button class="tab active" data-tab="inspector">Request &amp; Response</button>
        <button class="tab" data-tab="schema">Schema Lint</button>
        <button class="tab" data-tab="diff" id="diff-tab" style="display:none;">Cassette Diff</button>
      </div>
      <div id="view-content"></div>
    </main>
  </div>
  <script>
    const state = { cassette: null, inspect: null, lint: null, diff: null, selected: 0, query: '', tab: 'inspector' };

    function esc(str) {
      return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }

    function highlightJson(obj) {
      return esc(JSON.stringify(obj, null, 2)).replace(/&lt;REDACTED&gt;/g, '<span class="redacted">&lt;REDACTED&gt;</span>');
    }

    async function load() {
      const [c, i, l, d] = await Promise.all([
        fetch('/api/cassette').then(r => r.json()),
        fetch('/api/inspect').then(r => r.json()),
        fetch('/api/lint').then(r => r.json()),
        fetch('/api/diff').then(r => r.json()),
      ]);
      state.cassette = c;
      state.inspect = i;
      state.lint = l;
      state.diff = d;
      if (d && d.enabled) {
        document.getElementById('diff-tab').style.display = 'inline-block';
      }
      renderHeader();
      renderList();
      renderMain();
    }

    function renderHeader() {
      const i = state.inspect;
      const l = state.lint;
      const pills = [
        '<span class="pill">' + i.totalInteractions + ' interactions</span>',
        '<span class="pill">~' + i.totalEstimatedTokens + ' tokens</span>',
        '<span class="pill">' + i.redactedPlaceholderCount + ' redacted</span>',
        l.valid
          ? '<span class="pill ok">Schema Valid</span>'
          : '<span class="pill err">' + l.errorCount + ' Schema Errors</span>',
      ];
      document.getElementById('summary-pills').innerHTML = pills.join('');
    }

    function renderList() {
      const q = state.query.toLowerCase();
      const items = state.inspect.interactions.filter((item, idx) => {
        if (!q) return true;
        const raw = JSON.stringify(state.cassette.interactions[idx]).toLowerCase();
        return item.label.toLowerCase().includes(q) || raw.includes(q);
      });
      document.getElementById('interaction-list').innerHTML = items.map(item => {
        const active = item.index === state.selected ? ' active' : '';
        return '<div class="item' + active + '" data-idx="' + item.index + '">'
          + '<div><div class="item-title">#' + (item.index + 1) + ' ' + esc(item.label) + '</div>'
          + '<div class="item-meta">~' + item.estimatedTokens + ' tok • ' + (item.requestBytes + item.responseBytes) + 'B'
          + (item.durationMs !== undefined ? ' • ' + item.durationMs + 'ms' : '') + '</div></div>'
          + (item.overBudget ? '<span class="pill warn">bloat</span>' : '')
          + '</div>';
      }).join('');
      document.querySelectorAll('.item').forEach(el => {
        el.onclick = () => {
          state.selected = Number(el.getAttribute('data-idx'));
          renderList();
          renderMain();
        };
      });
    }

    function renderMain() {
      const el = document.getElementById('view-content');
      if (state.tab === 'inspector') {
        const entry = state.cassette.interactions[state.selected];
        if (!entry) { el.innerHTML = '<div class="card"><pre>No interaction selected.</pre></div>'; return; }
        el.innerHTML = '<div class="grid-2">'
          + '<div class="card"><div class="card-header"><span>Request</span><span>' + esc(entry.method) + '</span></div><pre>' + highlightJson(entry.request) + '</pre></div>'
          + '<div class="card"><div class="card-header"><span>Response</span><span>id=' + esc(entry.response.id) + '</span></div><pre>' + highlightJson(entry.response) + '</pre></div>'
          + '</div>';
      } else if (state.tab === 'schema') {
        if (state.lint.issues.length === 0) {
          el.innerHTML = '<div class="card"><div class="card-header"><span>Schema Lint</span></div><pre>All interactions conform to the MCP JSON-RPC 2.0 specification.</pre></div>';
          return;
        }
        el.innerHTML = '<div class="card"><div class="card-header"><span>Schema Issues</span></div>'
          + state.lint.issues.map(iss => '<div class="diff-row"><strong>#' + (iss.interactionIndex + 1) + ' ' + esc(iss.label) + '</strong> [' + esc(iss.severity) + '] ' + esc(iss.path) + '<br/>' + esc(iss.message) + '</div>').join('')
          + '</div>';
      } else if (state.tab === 'diff') {
        const diffs = state.diff && state.diff.diffs ? state.diff.diffs : [];
        if (diffs.length === 0) {
          el.innerHTML = '<div class="card"><div class="card-header"><span>Cassette Diff</span></div><pre>No differences found between cassettes.</pre></div>';
          return;
        }
        el.innerHTML = '<div class="card"><div class="card-header"><span>Cassette Diff</span><span>' + diffs.length + ' differences</span></div>'
          + diffs.map(d => '<div class="diff-row"><div><strong>' + esc(d.path) + '</strong> [' + esc(d.kind) + ']</div>'
            + '<div class="diff-exp">- ' + esc(JSON.stringify(d.expected)) + '</div>'
            + '<div class="diff-act">+ ' + esc(JSON.stringify(d.actual)) + '</div></div>').join('')
          + '</div>';
      }
    }

    document.getElementById('search').oninput = (e) => {
      state.query = e.target.value;
      renderList();
    };
    document.querySelectorAll('.tab').forEach(btn => {
      btn.onclick = () => {
        document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.tab = btn.getAttribute('data-tab');
        renderMain();
      };
    });

    load();
  </script>
</body>
</html>`;
}

export async function startUiServer(
  options: UiServerOptions,
): Promise<UiServerHandle> {
  const cassette = loadCassette(options.cassettePath);
  const compareCassette = options.comparePath
    ? loadCassette(options.comparePath)
    : undefined;

  const inspectResult = inspectCassette(cassette);
  const lintResult = validateCassetteSchema(cassette);
  const diffPayload = compareCassette
    ? {
        enabled: true,
        diffs: computeDiff(
          stripIgnoredFields(cassette.interactions),
          stripIgnoredFields(compareCassette.interactions),
        ),
      }
    : { enabled: false, diffs: [] };

  const html = renderHtml();

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = (req.url ?? '/').split('?')[0];

    if (reqUrl === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (reqUrl === '/api/cassette') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(cassette));
      return;
    }
    if (reqUrl === '/api/inspect') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(inspectResult));
      return;
    }
    if (reqUrl === '/api/lint') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(lintResult));
      return;
    }
    if (reqUrl === '/api/diff') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(diffPayload));
      return;
    }

    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : (options.port ?? 0);

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
