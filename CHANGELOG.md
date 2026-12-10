# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-11

### Added
- Initial public release of `mcp-vcr` under the MIT License.
- `mcp-vcr record`: Transparent `stdio` JSON-RPC 2.0 proxy that records `initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`, and `resources/templates/list` into deterministic YAML or JSON cassettes.
- Automatic secret redaction for Bearer tokens, API keys, JWTs, URL credentials, common secret keys, and custom `--redact` fields.
- `mcp-vcr replay`: Offline stdio mock server with JSON-RPC `id` remapping, `strict` (deep-sorted canonical `params`) and `fuzzy` (`method` + tool/prompt name or resource URI) matching, `--latency`, and `--fail-on-miss`.
- `mcp-vcr verify`: CI/CD drift detector that replays cassettes against a live MCP server, ignores `id` and `--ignore-fields`, and prints a colorized diff (exit `0` on match, `1` on drift).
- Stateful `LineBufferedJsonRpcParser` handling split chunks, multi-byte UTF-8 boundaries, and multi-line buffers.
- Zero-dependency demo server (`examples/demo-server.js`) and sample cassette (`examples/demo-cassette.yaml`).
- Unit and integration test suite using `vitest` and GitHub Actions CI matrix (Node 20 & 22).
