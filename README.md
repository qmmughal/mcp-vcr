<div align="center">

# mcp-vcr

**VCR / Polly.js for Model Context Protocol (MCP) servers — deterministic MCP testing, secret redaction, and schema drift detection in CI without burning LLM tokens.**

[![CI](https://github.com/qmmughal/mcp-vcr/actions/workflows/ci.yml/badge.svg)](https://github.com/qmmughal/mcp-vcr/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](tsconfig.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![llms.txt](https://img.shields.io/badge/GEO-llms.txt-6e5494)](llms.txt)

<p>
  <a href="#quickstart">Quickstart</a> •
  <a href="#try-the-built-in-demo-in-10-seconds">10-Second Demo</a> •
  <a href="#cli-reference">CLI Reference</a> •
  <a href="#github-actions-ci-integration">CI Integration</a> •
  <a href="#faq">FAQ</a> •
  <a href="llms.txt">llms.txt</a>
</p>

<img src="https://raw.githubusercontent.com/qmmughal/mcp-vcr/main/assets/demo.gif" alt="mcp-vcr terminal demo showing record, replay, verify, drift detection, and vitest test suite" width="900" />

</div>

---

## What is `mcp-vcr`? (TL;DR)

`mcp-vcr` is a **zero-config CLI record-and-replay proxy and CI contract-testing harness for [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) servers** communicating over `stdio` (newline-delimited JSON-RPC 2.0).

It sits transparently between any MCP client (Claude Desktop, Cursor, custom AI agents, or integration test runners) and any stdio MCP server (Node.js, Python, Go, Rust) to:

1. **Record** real MCP `initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, and `prompts/get` traffic into deterministic YAML or JSON cassettes while **automatically redacting API keys, Bearer tokens, JWTs, and passwords**.
2. **Replay** recorded cassettes completely offline with **strict canonical parameter matching** or **fuzzy tool-name matching**, automatic JSON-RPC `id` remapping, and configurable `--latency`.
3. **Verify** live MCP servers against saved cassettes in CI/CD to catch **tool schema changes, breaking output changes, and response drift** before shipping.

---

## Why `mcp-vcr`?

| Approach | Deterministic in CI? | Zero LLM / API Cost? | Automatic Secret Redaction? | Catches Live Server Drift? | Works With Any Language? |
| --- | :---: | :---: | :---: | :---: | :---: |
| **`mcp-vcr`** | Yes | Yes | Yes (`<REDACTED>`) | Yes (`mcp-vcr verify`) | Yes (any `stdio` MCP server) |
| **Hand-written JSON mocks** | Yes | Yes | Manual | No (mocks go stale silently) | Partial |
| **Live LLM + API E2E tests** | No (flaky) | No (expensive & rate-limited) | Risk of log leakage | Yes, but noisy | Yes |

---

## How It Works

```mermaid
flowchart LR
    Client["MCP Client / Test Runner"]
    Proxy["mcp-vcr (stdio JSON-RPC 2.0)"]
    Server["Live MCP Server (Node / Python / Go / Rust)"]
    Cassette[("YAML / JSON Cassette\n(Secrets Redacted)")]

    Client <-->|"record: transparent proxy"| Proxy
    Proxy <-->|"live stdio"| Server
    Proxy -->|"saves redacted pairs"| Cassette

    Client <-->|"replay: offline mock + ID remap"| Proxy
    Cassette -->|"strict or fuzzy match"| Proxy

    Cassette -->|"verify: replay requests"| Proxy
    Proxy <-->|"compare live responses"| Server
```

---

## Quickstart

Run directly with `npx` (requires **Node.js >= 20**):

### 1. Record a real MCP session

```bash
npx mcp-vcr record --cassette ./cassettes/github.yaml --redact apiKey,sessionToken -- npx -y @modelcontextprotocol/server-github
```

### 2. Replay offline in tests (no server or API keys needed)

```bash
npx mcp-vcr replay --cassette ./cassettes/github.yaml --mode strict --fail-on-miss
```

### 3. Detect server schema & output drift in CI

```bash
npx mcp-vcr verify --cassette ./cassettes/github.yaml --ignore-fields timestamp,requestId -- npx -y @modelcontextprotocol/server-github
```

---

## Try the Built-in Demo in 10 Seconds

This repository includes a zero-dependency demo MCP server ([`examples/demo-server.js`](examples/demo-server.js)) and sample cassette ([`examples/demo-cassette.yaml`](examples/demo-cassette.yaml)) so you can test every workflow locally without external credentials:

```bash
git clone https://github.com/qmmughal/mcp-vcr.git
cd mcp-vcr
npm install
npm run build

# 1. Verify the cassette against the live demo server (exits 0)
node dist/cli.js verify --cassette examples/demo-cassette.yaml -- node examples/demo-server.js

# 2. Simulate schema & output drift (exits 1 with colorized diff)
node dist/cli.js verify --cassette examples/demo-cassette.yaml -- node examples/demo-server.js --drift

# 3. Replay offline over stdio with JSON-RPC ID remapping
printf '{"jsonrpc":"2.0","id":99,"method":"tools/call","params":{"arguments":{"city":"Tokyo","units":"celsius"},"name":"get_weather"}}\n' | node dist/cli.js replay --cassette examples/demo-cassette.yaml --mode strict
```

---

## CLI Reference

### `mcp-vcr record`

Spawns the target MCP server (`stdio: ['pipe', 'pipe', 'inherit']`), forwards every `stdin`/`stdout` JSON-RPC message verbatim, and saves redacted request/response pairs to `--cassette`.

```bash
mcp-vcr record --cassette <path> [--redact <keys>] [--strict] -- <server-command> [server-args...]
```

| Option | Description |
| --- | --- |
| `--cassette <path>` | Output cassette file path (`.yaml`, `.yml`, or `.json`). |
| `--redact <keys>` | Comma-separated extra field names to replace with `<REDACTED>`. Built-in patterns automatically mask Bearer tokens, API keys (`sk-`, `ghp_`, `AKIA...`, etc.), JWTs, URL passwords, and keys like `password`, `token`, `apiKey`, `authorization`, and `secret`. |
| `--strict` | Restricts recording to standard MCP methods (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`, `resources/templates/list`) and exits non-zero on malformed JSON-RPC frames or unanswered requests. |

### `mcp-vcr replay`

Responds to incoming `stdin` JSON-RPC requests using recorded entries from `--cassette` **without spawning the real MCP server**, remapping each response `id` to match the live client's request `id`.

```bash
mcp-vcr replay --cassette <path> [--mode <strict|fuzzy>] [--latency <ms>] [--fail-on-miss]
```

| Option | Description |
| --- | --- |
| `--cassette <path>` | Input cassette file path (`.yaml`, `.yml`, or `.json`). |
| `--mode <mode>` | `strict` (default): matches `method` + deep-sorted canonical `params`, returning `-32601` (unknown method) or `-32602` (param mismatch) on miss.<br>`fuzzy`: tries strict first, then falls back to `method` + `params.name` (`tools/call`, `prompts/get`) or `method` + `params.uri` (`resources/read`) for dynamic args like timestamps/UUIDs. |
| `--latency <ms>` | Simulates realistic tool execution delay in milliseconds (default: `0`). |
| `--fail-on-miss` | Exits with code `1` on stream close if any incoming request missed the cassette. |

### `mcp-vcr verify`

Spawns the real MCP server, replays every recorded request sequentially (sending `notifications/initialized` automatically after `initialize`), redacts live secrets using the cassette's redaction rules, ignores volatile fields, prints a colorized diff on mismatch, and exits `0` on match or `1` on drift.

```bash
mcp-vcr verify --cassette <path> [--ignore-fields <fields>] [--timeout <ms>] -- <server-command> [server-args...]
```

| Option | Description |
| --- | --- |
| `--cassette <path>` | Cassette file path (`.yaml`, `.yml`, or `.json`). |
| `--ignore-fields <fields>` | Comma-separated field names or dot-paths (e.g. `timestamp,result.meta.traceId`) excluded from diff comparison. Top-level `id` is always ignored. |
| `--timeout <ms>` | Per-request timeout in milliseconds (default: `10000`). |

---

## Cassette Format Example

```yaml
version: 1
meta:
  recordedAt: "2026-01-01T00:00:00.000Z"
  command: "node examples/demo-server.js"
interactions:
  - method: tools/call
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

## Programmatic TypeScript API

`mcp-vcr` also exports its core primitives for custom test harnesses:

```ts
import {
  recordSession,
  replaySession,
  verifySession,
  loadCassette,
  saveCassette,
  createRedactor,
  CassetteMatcher,
  LineBufferedJsonRpcParser,
} from 'mcp-vcr';
```

---

## GitHub Actions CI Integration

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
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - name: Verify MCP server against recorded cassette
        run: npx mcp-vcr verify --cassette ./tests/cassettes/server.yaml --ignore-fields timestamp -- node ./dist/server.js
```

---

## FAQ

<details>
<summary><strong>Does <code>mcp-vcr</code> work with Python, Go, or Rust MCP servers?</strong></summary>

Yes. Because `mcp-vcr` intercepts newline-delimited JSON-RPC 2.0 over `stdio`, it is completely language-agnostic and works with servers written in TypeScript/Node.js, Python (`uvx`, `python -m`), Go, Rust, or Docker containers.

</details>

<details>
<summary><strong>Does secret redaction break the live server while recording?</strong></summary>

No. During `mcp-vcr record`, live `stdin` and `stdout` JSON-RPC frames are forwarded verbatim between the client and the MCP server so authentication and tool calls succeed normally. Redaction only applies to what is written to the cassette file on disk.

</details>

<details>
<summary><strong>How do I handle dynamic UUIDs, timestamps, or non-deterministic fields?</strong></summary>

- During **`replay`**, use `--mode fuzzy` so `tools/call` and `prompts/get` match by `method` + `params.name` (and `resources/read` by `method` + `params.uri`) regardless of dynamic arguments.
- During **`verify`**, use `--ignore-fields timestamp,requestId` (or dot-paths like `result.meta.latencyMs`) to skip volatile response fields during drift detection.

</details>

<details>
<summary><strong>How does `strict` mode handle JSON object key ordering differences?</strong></summary>

In `strict` mode, `mcp-vcr` recursively canonicalizes `params` by sorting object keys lexicographically before comparing, so `{ city: "Tokyo", units: "celsius" }` and `{ units: "celsius", city: "Tokyo" }` match reliably while preserving array element order.

</details>

<details>
<summary><strong>Where can AI coding assistants and LLM crawlers read a concise spec?</strong></summary>

See [`llms.txt`](llms.txt) at the root of the repository for a structured machine-readable summary of commands, flags, cassette schemas, and exports.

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
