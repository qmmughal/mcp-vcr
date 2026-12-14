# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-14

### Added
- **Offline Cassette Diff (`mcp-vcr diff <cassetteA> <cassetteB>`)**: Compare two recorded cassettes offline without spawning an MCP server and export `text`, `markdown`, `junit`, `json`, or standalone `html` reports.
- **Standalone HTML Drift Reports (`--format html`)**: Self-contained dark-mode HTML drift reports for `verify` and `diff`.
- **Streamable HTTP SSE Replay (`--sse` & `Accept: text/event-stream`)**: `replay --port <n>` now serves `text/event-stream` SSE responses automatically or when `--sse` is passed.
- **Chaos Latency Jitter (`--jitter <ms>`)**: Deterministic seeded `0..ms` latency jitter in `ChaosEngine` and `mcp-vcr replay`.
- **Client Config Auto-Detection & Listing (`wrap --client`, `wrap --list`)**: Auto-resolve `claude`, `cursor`, and `windsurf` config paths across Windows, macOS, and Linux, and list configured servers before wrapping.
- **Scoped Test Helper (`withCassette`)**: Added `withCassette()` in `mcp-vcr/testing` for automatic client teardown and `failOnMiss` assertions.
- **Node 24 CI Matrix**: Expanded `.github/workflows/ci.yml` to test across Node `20`, `22`, and `24`.

## [0.2.2] - 2026-12-11

### Added
- Multi-stage `Dockerfile` and `.dockerignore` for container distribution (`ghcr.io/qmmughal/mcp-vcr`).
- Automated multi-channel publishing in `.github/workflows/release.yml`:
  - GitHub Release `.tgz` tarball attachment (`mcp-vcr-0.2.2.tgz`)
  - Scoped GitHub Packages release (`@qmmughal/mcp-vcr`)
  - GitHub Container Registry image (`ghcr.io/qmmughal/mcp-vcr`)
  - npmjs.org provenance publish (`NPM_TOKEN`)

## [0.2.1] - 2026-12-11

### Changed
- Made `action.yml` self-contained via `${{ github.action_path }}` so `uses: qmmughal/mcp-vcr@v0.2.1` works from GitHub Marketplace without requiring npm registry publication.
- Added composite GitHub Action smoke test to `.github/workflows/ci.yml`.

## [0.2.0] - 2026-12-11

### Added
- **Streamable HTTP & SSE transport support**: `--target <url>` and `--port <n>` across `record`, `replay`, and `verify`, plus a zero-dependency HTTP demo server (`examples/demo-http-server.js`).
- **Snapshot update mode (`verify --update` / `-u`)**: Refresh drifted cassette responses in place while preserving `<REDACTED>` secret masking.
- **Reusable GitHub Action (`action.yml`) & CI reporters**: `--format <text|markdown|junit|json>`, `--report-file <path>`, and `--github-summary` (`$GITHUB_STEP_SUMMARY` integration).
- **Chaos & fault injection**: `--fail-rate`, `--chaos-seed`, `--inject-error <target|*>:<code>:<message>`, and `--timeout-tool <target|*>:<ms>` for deterministic AI agent error-recovery testing.
- **Client config wrapper (`mcp-vcr wrap` / `unwrap`)**: Auto-wrap and restore `mcpServers` entries in Claude Desktop, Cursor, and Windsurf JSON configs.
- **First-class test helper API (`mcp-vcr/testing`)**: `createReplayClient`, `assertCassetteMatch`, and `mcpVcrMatchers` (`toMatchMcpCassette`) for Vitest/Node suites.
- **Cassette inspector & secret auditor (`mcp-vcr inspect`, `mcp-vcr audit`)**: Profile `tools/list` and tool response LLM token bloat, latency percentiles (`durationMs` recorded automatically), and scan/fix unredacted secret leaks (`--fix`).
- **MCP Spec & JSON Schema validator (`mcp-vcr lint` & `verify --validate-schema`)**: Validate JSON-RPC 2.0 envelopes, tool `inputSchema`, and `content[]` blocks.
- **Interactive local web UI (`mcp-vcr ui`)**: Browse cassette interactions, token profiles, schema lint results, and side-by-side diffs (`--compare`).
- **Automated release workflow (`.github/workflows/release.yml`)**: Runs full verification, creates GitHub Releases, and publishes npm packages with provenance on `v*` tags.
- **Second animated demo GIF (`assets/features-demo.gif`)** showcasing HTTP verify, chaos injection, `--update`, `inspect`, `audit`, `lint`, `wrap`, and Markdown CI summaries.

## [0.1.0] - 2026-12-11

### Added
- Initial public release of `mcp-vcr` under the MIT License.
- `mcp-vcr record`, `mcp-vcr replay`, and `mcp-vcr verify` over `stdio` JSON-RPC 2.0.
- Automatic secret redaction for Bearer tokens, API keys, JWTs, URL credentials, and custom `--redact` fields.
- Zero-dependency demo server (`examples/demo-server.js`), sample cassette (`examples/demo-cassette.yaml`), Vitest test suite, and GitHub Actions CI matrix (Node 20 & 22).
