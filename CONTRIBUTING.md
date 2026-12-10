# Contributing to mcp-vcr

Thank you for your interest in contributing to **mcp-vcr**! Every contribution—bug fixes, new features, documentation improvements, or issue reports—is welcome.

## Development Setup

Requirements:
- **Node.js >= 20**
- **npm >= 10**
- **Python 3 + Pillow + FFmpeg** (only required if regenerating `assets/demo.gif`)

Clone the repository and install dependencies:

```bash
git clone https://github.com/qmmughal/mcp-vcr.git
cd mcp-vcr
npm install
```

## Verification Checklist

Before opening a pull request, ensure all checks pass locally:

```bash
npm run lint
npm run typecheck
npm run build
npm test
```

You can also run the built CLI against the included demo MCP server:

```bash
node dist/cli.js verify --cassette examples/demo-cassette.yaml -- node examples/demo-server.js
node dist/cli.js verify --cassette examples/demo-cassette.yaml -- node examples/demo-server.js --drift
```

## Regenerating the Demo GIF

If you modify CLI output formatting or add new workflows and want to update `assets/demo.gif`:

```bash
npm run build
python scripts/generate-demo-gif.py
```

The script executes the real `dist/cli.js` binary and `npm test` suite to capture authentic terminal output.

## Pull Request Process

1. Fork the repository and create a feature branch from `main` (e.g., `feat/fuzzy-header-match` or `fix/windows-spawn`).
2. Write clear unit or integration tests in `tests/` for your changes.
3. Keep changes focused and well-typed (`strict: true`, `noUncheckedIndexedAccess: true`).
4. Update `README.md`, `CHANGELOG.md`, or `llms.txt` if you change CLI flags or public APIs.
5. Open a pull request against `main` using the PR template.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
