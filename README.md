<div align="center">

# mcp-vcr

**VCR / Polly.js for Model Context Protocol (MCP) servers — deterministic stdio & Streamable HTTP/SSE record-and-replay proxy, chaos fault injection, token bloat profiler, secret redaction, and CI drift detection.**

[![npm version](https://img.shields.io/npm/v/mcp-vcr.svg?logo=npm&color=cb3837)](https://www.npmjs.com/package/mcp-vcr)
[![npm downloads](https://img.shields.io/npm/dm/mcp-vcr.svg?color=cb3837)](https://www.npmjs.com/package/mcp-vcr)
[![CI](https://github.com/qmmughal/mcp-vcr/actions/workflows/ci.yml/badge.svg)](https://github.com/qmmughal/mcp-vcr/actions/workflows/ci.yml)
[![Release](https://github.com/qmmughal/mcp-vcr/actions/workflows/release.yml/badge.svg)](https://github.com/qmmughal/mcp-vcr/actions/workflows/release.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![llms.txt](https://img.shields.io/badge/GEO-llms.txt-6e5494)](llms.txt)

<p>
  <a href="#quickstart">Quickstart</a> •
  <a href="#whats-new-in-v020">v0.2.0 Features</a> •
  <a href="#try-the-built-in-demo-in-10-seconds">10-Second Demo</a> •
  <a href="#cli-reference">CLI Reference</a> •
  <a href="#github-action--ci-integration">GitHub Action</a> •
  <a href="#faq">FAQ</a> •
  <a href="llms.txt">llms.txt</a>
</p>

<img src="https://raw.githubusercontent.com/qmmughal/mcp-vcr/main/assets/demo.gif" alt="mcp-vcr terminal demo showing record, replay, verify, drift detection, and vitest test suite" width="900" />

</div>

---

## What is `mcp-vcr`? (TL;DR)

`mcp-vcr` is a **zero-config CLI record-and-replay proxy, chaos tester, and CI contract-testing harness for [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) servers** over both **`stdio`** (newline-delimited JSON-RPC 2.0) and **Streamable HTTP / SSE**.

It sits transparently between any MCP client (Claude Desktop, Cursor, Windsurf, custom AI agents, or Vitest/Jest suites) and any MCP server (Node.js, Python, Go, Rust) to:

1. **Record** real MCP sessions into deterministic YAML or JSON cassettes while **automatically redacting Bearer tokens, API keys, JWTs, and passwords**.
2. **Replay** recorded cassettes completely offline (over `stdio` or HTTP) with **strict canonical matching**, **fuzzy tool-name matching**, JSON-RPC `id` remapping, and **deterministic chaos fault injection**.
3. **Verify & Update** live MCP servers against saved cassettes in CI/CD, catch **schema and response drift**, export **Markdown / JUnit / JSON** reports, and refresh snapshots with `--update`.
4. **Inspect, Audit, Lint & Browse** cassettes for LLM context-window token bloat, unredacted secret leaks, MCP JSON-RPC 2.0 compliance, and visual side-by-side diffs (`mcp-vcr ui`).

---

## What's New in v0.2.0

<div align="center">
  <img src="https://raw.githubusercontent.com/qmmughal/mcp-vcr/main/assets/features-demo.gif" alt="mcp-vcr v0.2.0 terminal demo showing Streamable HTTP verify, chaos fault injection, snapshot update, token bloat inspect, secret audit, schema lint, and client config wrap" width="900" />
</div>

| Feature | Command / Export | Why It Matters |
| --- | --- | --- |
| **Streamable HTTP & SSE Transport** | `--target <url>` / `--port <n>` | Record, replay, and verify remote or local HTTP/SSE MCP servers alongside `stdio`. |
| **Snapshot Update Mode** | `mcp-vcr verify --update` (`-u`) | Refresh drifted cassettes in one command while preserving `<REDACTED>` secret masks. |
| **Reusable GitHub Action & Reporters** | `uses: qmmughal/mcp-vcr@v0.3.0` / `--format` | Post rich Markdown drift tables to `$GITHUB_STEP_SUMMARY` or export JUnit XML, JSON, or standalone HTML reports. |
| **Chaos & Fault Injection** | `--fail-rate`, `--inject-error`, `--timeout-tool` | Test how AI agents recover from rate limits, timeouts, and tool errors deterministically with `--chaos-seed`. |
| **Client Config Auto-Wrapper** | `mcp-vcr wrap` / `unwrap` | One-command recording wrapper for `claude_desktop_config.json`, `.cursor/mcp.json`, or Windsurf configs. |
| **First-Class Test Helper API** | `import { createReplayClient } from 'mcp-vcr/testing'` | Write 3-line Vitest / Node tests and `expect(...).toMatchMcpCassette()` assertions. |
| **Token Bloat Profiler & Secret Audit** | `mcp-vcr inspect` & `mcp-vcr audit [--fix]` | Catch oversized `tools/list` / tool payloads bloating LLM context windows and block secret leaks before commit. |
| **MCP Spec & JSON Schema Validator** | `mcp-vcr lint` / `verify --validate-schema` | Catch malformed `inputSchema` or invalid `content[]` blocks before MCP clients break. |
| **Interactive Local Web UI** | `mcp-vcr ui` | Browse requests/responses, `<REDACTED>` pills, token profiles, and side-by-side cassette diffs in your browser. |
| **Automated Tag Releases** | `.github/workflows/release.yml` | Builds, verifies, creates GitHub Releases, and publishes npm provenance releases on `v*` tags. |

---

## Why `mcp-vcr`?

| Approach | Deterministic in CI? | Zero LLM / API Cost? | Automatic Secret Redaction? | Catches Live Server Drift? | Chaos Fault Testing? |
| --- | :---: | :---: | :---: | :---: | :---: |
| **`mcp-vcr`** | Yes | Yes | Yes (`<REDACTED>` + `audit`) | Yes (`verify` + GitHub Action) | Yes (`--fail-rate`, `--inject-error`) |
| **Hand-written JSON mocks** | Yes | Yes | Manual | No (mocks go stale silently) | Manual |
| **Live LLM + API E2E tests** | No (flaky) | No (expensive & rate-limited) | Risk of log leakage | Yes, but noisy | Hard to reproduce |

---

## How It Works

```mermaid
flowchart LR
    Client["MCP Client / Agent / Vitest"]
    Proxy["mcp-vcr (stdio & Streamable HTTP/SSE)"]
    Server["Live MCP Server (Node / Python / Go / Rust)"]
    Cassette[("YAML / JSON Cassette\n(Secrets Redacted)")]

    Client <-->|"record / wrap"| Proxy
    Proxy <-->|"live stdio or HTTP"| Server
    Proxy -->|"saves redacted pairs + latency"| Cassette

    Client <-->|"replay (strict / fuzzy / chaos)"| Proxy
    Cassette -->|"matches + remaps ID"| Proxy

    Cassette -->|"verify / update / lint"| Proxy
    Proxy <-->|"compare live responses"| Server
```

---

## Installation & Distribution

| Channel | Command |
| --- | --- |
| **[npx / npmjs.org](https://www.npmjs.com/package/mcp-vcr)** | `npx mcp-vcr --help` |
| **GitHub Packages** | `npm install @qmmughal/mcp-vcr --registry=https://npm.pkg.github.com` |
| **Docker (GHCR)** | `docker run --rm -i ghcr.io/qmmughal/mcp-vcr:latest --help` |
| **GitHub Release Tarball** | `npm install -g https://github.com/qmmughal/mcp-vcr/releases/download/v0.3.0/mcp-vcr-0.3.0.tgz` |
| **GitHub Actions Marketplace** | `uses: qmmughal/mcp-vcr@v0.3.0` |

---

## Quickstart

Run directly with `npx` (requires **Node.js >= 20**):

### 1. Record a live MCP session (stdio or HTTP)

```bash
# Stdio MCP server
npx mcp-vcr record --cassette ./cassettes/github.yaml --redact apiKey,sessionToken -- npx -y @modelcontextprotocol/server-github

# Streamable HTTP / SSE MCP server
npx mcp-vcr record --cassette ./cassettes/remote.yaml --target https://your-mcp-server.example.com/mcp --port 4310
```

### 2. Replay offline in tests (with optional chaos fault injection)

```bash
# Stdio offline replay
npx mcp-vcr replay --cassette ./cassettes/github.yaml --mode strict --fail-on-miss

# HTTP offline replay with simulated rate-limit chaos
npx mcp-vcr replay --cassette ./cassettes/github.yaml --port 4311 --inject-error "get_weather:-32029:Rate limit exceeded"
```

### 3. Detect server drift in CI (or update snapshots with `-u`)

```bash
# Verify stdio or HTTP server against cassette
npx mcp-vcr verify --cassette ./cassettes/github.yaml --validate-schema --ignore-fields timestamp -- npx -y @modelcontextprotocol/server-github

# Refresh cassette snapshots in place when tool outputs intentionally change
npx mcp-vcr verify --cassette ./cassettes/github.yaml --update -- npx -y @modelcontextprotocol/server-github
```

---

## Try the Built-in Demo in 10 Seconds

This repository includes zero-dependency **stdio** ([`examples/demo-server.js`](examples/demo-server.js)) and **Streamable HTTP** ([`examples/demo-http-server.js`](examples/demo-http-server.js)) demo MCP servers plus a sample cassette ([`examples/demo-cassette.yaml`](examples/demo-cassette.yaml)):

```bash
git clone https://github.com/qmmughal/mcp-vcr.git
cd mcp-vcr
npm install
npm run build

# 1. Verify the cassette against the live demo server (exits 0)
node dist/cli.js verify --cassette examples/demo-cassette.yaml -- node examples/demo-server.js

# 2. Simulate schema & output drift (exits 1 with colorized diff)
node dist/cli.js verify --cassette examples/demo-cassette.yaml -- node examples/demo-server.js --drift

# 3. Profile token bloat, scan for leaked secrets, and lint MCP schemas
node dist/cli.js inspect --cassette examples/demo-cassette.yaml
node dist/cli.js audit --cassette examples/demo-cassette.yaml
node dist/cli.js lint --cassette examples/demo-cassette.yaml

# 4. Open the local web UI to browse interactions visually
node dist/cli.js ui --cassette examples/demo-cassette.yaml
```

---

## CLI Reference

### `mcp-vcr record`

```bash
mcp-vcr record --cassette <path> [--redact <keys>] [--strict] [--target <url> --port <n>] -- <server-command> [server-args...]
```

- `--cassette <path>`: Output cassette file path (`.yaml`, `.yml`, or `.json`).
- `--redact <keys>`: Comma-separated extra field names to mask as `<REDACTED>` (built-in rules mask Bearer tokens, `sk-`/`ghp_`/`AKIA...` API keys, JWTs, URL passwords, `password`, `token`, `apiKey`, `authorization`, `secret`).
- `--strict`: Restricts recording to standard MCP methods and exits non-zero on malformed frames or unanswered requests.
- `--target <url>` / `--port <n>`: Start a transparent local Streamable HTTP / SSE recording proxy forwarding to `<url>`.

### `mcp-vcr replay`

```bash
mcp-vcr replay --cassette <path> [--mode <strict|fuzzy>] [--latency <ms>] [--fail-on-miss] [--port <n>] [--sse] [--fail-rate <0..1>] [--chaos-seed <n>] [--jitter <ms>] [--inject-error <rule>] [--timeout-tool <rule>]
```

- `--mode <strict|fuzzy>`: `strict` (default) matches `method` + deep-sorted canonical `params`; `fuzzy` falls back to `method` + `params.name` (`tools/call`, `prompts/get`) or `method` + `params.uri` (`resources/read`).
- `--latency <ms>`: Simulated response delay in milliseconds.
- `--fail-on-miss`: Exits `1` on close if any request missed the cassette.
- `--port <n>` / `--sse`: Serve replay over Streamable HTTP on `127.0.0.1:<n>` (responding with `text/event-stream` SSE payloads when `--sse` or `Accept: text/event-stream` is set).
- `--fail-rate <0..1>` + `--chaos-seed <n>` + `--jitter <ms>`: Reproducibly inject JSON-RPC `-32000` failures and `0..ms` latency jitter.
- `--inject-error "<toolOrMethod|*>:<code>:<message>"`: Force a specific JSON-RPC error on matching tool/method calls (repeatable).
- `--timeout-tool "<toolOrMethod|*>:<ms>"`: Inject extra per-tool latency (repeatable).

### `mcp-vcr verify` & `mcp-vcr diff`

```bash
mcp-vcr verify --cassette <path> [--target <url>] [-u|--update] [--validate-schema] [--ignore-fields <fields>] [--format <text|markdown|junit|json|html>] [--report-file <path>] [--github-summary] [--timeout <ms>] -- <server-command> [server-args...]

# Compare two recorded cassettes offline
mcp-vcr diff <cassetteA> <cassetteB> [--ignore-fields <fields>] [--format <text|markdown|junit|json|html>] [--report-file <path>] [--github-summary]
```

- `--target <url>`: Verify a live Streamable HTTP / SSE server URL instead of spawning a stdio child process.
- `-u, --update`: Refresh drifted cassette responses in place (preserving secret redaction).
- `--validate-schema`: Also validate live responses against the MCP JSON-RPC 2.0 schema.
- `--ignore-fields <fields>`: Comma-separated field names or dot-paths (e.g. `timestamp,result.meta.traceId`) excluded from diffing.
- `--format <text|markdown|junit|json|html>`, `--report-file <path>`, `--github-summary`: Export reports (including standalone dark-mode HTML) or append a Markdown summary to `$GITHUB_STEP_SUMMARY`.

### `mcp-vcr inspect`, `audit`, `lint`, `wrap`, `unwrap`, and `ui`

```bash
# Profile estimated LLM tokens, bytes, latency, and context-bloat warnings
mcp-vcr inspect --cassette ./cassettes/server.yaml --token-budget 2000 [--json]

# Fail CI / pre-commit if unredacted secrets exist (or auto-redact with --fix)
mcp-vcr audit --cassette ./cassettes/server.yaml [--redact <keys>] [--fix] [--json]

# Validate MCP JSON-RPC 2.0 tool/resource/prompt schemas
mcp-vcr lint --cassette ./cassettes/server.yaml [--strict] [--json]

# Auto-detect Claude Desktop / Cursor / Windsurf config, list servers, or wrap/restore for 1-click recording
mcp-vcr wrap --client cursor --list
mcp-vcr wrap --client cursor --server github --cassette ./cassettes/github.yaml --redact apiKey
mcp-vcr unwrap --client cursor --server github

# Launch interactive local web UI (and optional side-by-side cassette diff)
mcp-vcr ui --cassette ./cassettes/v1.yaml [--compare ./cassettes/v2.yaml] [--port 4318]
```

---

## Programmatic Testing API (`mcp-vcr/testing`)

Write deterministic Vitest / Node tests against cassettes in 5 lines without spawning external APIs:

```ts
import { expect } from 'vitest';
import {
  withCassette,
  assertCassetteMatch,
  mcpVcrMatchers,
} from 'mcp-vcr/testing';

expect.extend(mcpVcrMatchers);

// 1. Offline replay in unit tests with automatic cleanup
const weather = await withCassette(
  { cassettePath: './cassettes/weather.yaml', mode: 'fuzzy', failOnMiss: true },
  (client) => client.callTool('get_weather', { city: 'Tokyo' }),
);

// 2. Contract verification in integration tests
await assertCassetteMatch({
  cassettePath: './cassettes/weather.yaml',
  command: 'node',
  args: ['./dist/server.js'],
  ignoreFields: ['timestamp'],
  validateSchema: true,
});
```

---

## GitHub Action & CI Integration

Drop the reusable [`qmmughal/mcp-vcr`](action.yml) GitHub Action into any workflow to verify your MCP server on every PR and post a Markdown drift summary directly in GitHub Actions:

```yaml
name: MCP Contract Verification

on:
  push:
    branches: [main]
  pull_request:

jobs:
  verify-mcp:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run build
      - name: Verify MCP server against recorded cassette
        uses: qmmughal/mcp-vcr@v0.3.0
        with:
          cassette: ./tests/cassettes/server.yaml
          command: node ./dist/server.js
          ignore-fields: timestamp,requestId
          validate-schema: "true"
          format: markdown
```

---

## Cassette Format Example

```yaml
version: 1
meta:
  recordedAt: "2026-01-01T00:00:00.000Z"
  command: "node examples/demo-server.js"
interactions:
  - method: tools/call
    durationMs: 4
    request:
      jsonrpc: "2.0"
      id: 4
      method: tools/call
      params:
        name: get_weather
        arguments:
          city: Tokyo
          units: celsius
    response:
      jsonrpc: "2.0"
      id: 4
      result:
        content:
          - type: text
            text: "Tokyo: 22 (sunny)"
        structuredContent:
          city: Tokyo
          units: celsius
          temperature: 22
          condition: sunny
```

---

## FAQ

<details>
<summary><strong>Does <code>mcp-vcr</code> support both stdio and remote HTTP/SSE MCP servers?</strong></summary>

Yes. Omit `--target` for standard `stdio` MCP servers (Node.js, Python, Go, Rust), or pass `--target <url>` to `record` and `verify` (and `--port <n>` to `replay`) for Streamable HTTP / SSE MCP servers.

</details>

<details>
<summary><strong>Does secret redaction break live recording or <code>verify</code>?</strong></summary>

No. During `record`, live requests and responses pass through untouched so the real server works normally while only the saved cassette is redacted. During `verify`, `mcp-vcr` applies the same redaction rules to live responses before diffing so `<REDACTED>` fields match cleanly without leaking secrets in CI logs.

</details>

<details>
<summary><strong>How do I test AI agent error handling and retries?</strong></summary>

Use `mcp-vcr replay` with `--inject-error "tool_name:-32029:Rate limit"`, `--timeout-tool "tool_name:3000"`, or `--fail-rate 0.3 --chaos-seed 42` to inject deterministic faults offline.

</details>

<details>
<summary><strong>How do I update a cassette when a tool schema changes intentionally?</strong></summary>

Run `mcp-vcr verify --cassette path/to/cassette.yaml --update -- node server.js`. It refreshes drifted interactions in place while preserving secret redaction.

</details>

<details>
<summary><strong>Where can AI coding assistants and LLM crawlers read a concise spec?</strong></summary>

See [`llms.txt`](llms.txt) at the root of the repository for a structured machine-readable summary of commands, flags, cassette schemas, and programmatic exports.

</details>

---

## Contributing & Community

- **Contributing Guide:** [`CONTRIBUTING.md`](CONTRIBUTING.md)
- **Code of Conduct:** [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md)
- **Security Policy:** [`SECURITY.md`](SECURITY.md)
- **Changelog:** [`CHANGELOG.md`](CHANGELOG.md)
- **Machine-Readable Docs:** [`llms.txt`](llms.txt)

## License

Licensed under the [MIT License](LICENSE).
