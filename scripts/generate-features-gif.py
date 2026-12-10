#!/usr/bin/env python3
"""
Generate assets/features-demo.gif by executing real mcp-vcr v0.2.0 commands
across HTTP transport, chaos injection, snapshot update, inspect, audit, lint,
client config wrap, and CI Markdown reporting.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import List, Sequence, Tuple

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
GIF_PATH = ROOT / "assets" / "features-demo.gif"

WIDTH = 960
HEIGHT = 620
PADDING_X = 20
TITLEBAR_H = 40
BODY_TOP = TITLEBAR_H + 14
BODY_BOTTOM = HEIGHT - 28
LINE_HEIGHT = 18
FONT_SIZE = 13
MAX_COLS = 124

BG_COLOR = (13, 17, 23)
TITLEBAR_COLOR = (22, 27, 34)
BORDER_COLOR = (48, 54, 61)
DEFAULT_FG = (230, 237, 243)
PROMPT_USER_FG = (126, 231, 135)
PROMPT_PATH_FG = (121, 192, 255)
COMMENT_FG = (139, 148, 158)
HEADER_BG = (28, 35, 45)
HEADER_FG = (165, 214, 255)

ANSI_COLOR_MAP = {
    30: (110, 118, 129),
    31: (255, 123, 114),
    32: (63, 185, 80),
    33: (210, 153, 34),
    34: (88, 166, 255),
    35: (188, 140, 255),
    36: (57, 197, 207),
    37: (230, 237, 243),
    90: (139, 148, 158),
    91: (255, 161, 152),
    92: (86, 211, 100),
    93: (227, 179, 65),
    94: (121, 192, 255),
    95: (210, 168, 255),
    96: (86, 212, 221),
    97: (255, 255, 255),
}

SGR_RE = re.compile(r"\x1b\[([0-9;]*)m")
NON_SGR_ANSI_RE = re.compile(r"\x1b(?:\][^\x07]*\x07|\[[0-9;?]*[A-Za-z])")

Segment = Tuple[str, Tuple[int, int, int], bool]
StyledLine = List[Segment]


def load_fonts() -> Tuple[ImageFont.FreeTypeFont, ImageFont.FreeTypeFont]:
    regular_candidates = [
        Path("C:/Windows/Fonts/consola.ttf"),
        Path("C:/Windows/Fonts/cour.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"),
    ]
    bold_candidates = [
        Path("C:/Windows/Fonts/consolab.ttf"),
        Path("C:/Windows/Fonts/courbd.ttf"),
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"),
    ]
    reg_path = next((p for p in regular_candidates if p.exists()), None)
    bold_path = next((p for p in bold_candidates if p.exists()), None)
    if reg_path is None:
        raise RuntimeError("No monospace TTF font found.")
    return (
        ImageFont.truetype(str(reg_path), FONT_SIZE),
        ImageFont.truetype(str(bold_path or reg_path), FONT_SIZE),
    )


def wrap_styled_line(segments: StyledLine, max_cols: int) -> List[StyledLine]:
    if not segments:
        return [[]]
    wrapped: List[StyledLine] = []
    current: StyledLine = []
    col = 0
    for text, color, is_bold in segments:
        remaining = text
        while remaining:
            space = max_cols - col
            if space <= 0:
                wrapped.append(current)
                current = []
                col = 0
                space = max_cols
            take = remaining[:space]
            remaining = remaining[space:]
            current.append((take, color, is_bold))
            col += len(take)
            if col >= max_cols and remaining:
                wrapped.append(current)
                current = []
                col = 0
    wrapped.append(current)
    return wrapped


def parse_ansi_lines(raw_text: str) -> List[StyledLine]:
    clean_text = (
        raw_text.replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("✓", "[PASS]")
        .replace("✔", "[PASS]")
        .replace("×", "[FAIL]")
        .replace("✗", "[FAIL]")
    )
    lines: List[StyledLine] = []
    fg = DEFAULT_FG
    bold = False
    dim = False

    for raw_line in clean_text.split("\n"):
        segments: StyledLine = []
        pos = 0
        tokens = [(m.start(), m.end(), m.group(1)) for m in SGR_RE.finditer(raw_line)]

        def effective_color() -> Tuple[int, int, int]:
            if dim and fg == DEFAULT_FG:
                return (139, 148, 158)
            if dim:
                return tuple(max(70, int(c * 0.72)) for c in fg)  # type: ignore[return-value]
            return fg

        for start, end, codes_str in tokens:
            if start > pos:
                chunk = NON_SGR_ANSI_RE.sub("", raw_line[pos:start])
                if chunk:
                    segments.append((chunk, effective_color(), bold))
            codes = [int(c) for c in codes_str.split(";") if c.isdigit()] or [0]
            for code in codes:
                if code == 0:
                    fg = DEFAULT_FG
                    bold = False
                    dim = False
                elif code == 1:
                    bold = True
                elif code == 2:
                    dim = True
                elif code == 22:
                    bold = False
                    dim = False
                elif code == 39:
                    fg = DEFAULT_FG
                elif code in ANSI_COLOR_MAP:
                    fg = ANSI_COLOR_MAP[code]
            pos = end

        if pos < len(raw_line):
            chunk = NON_SGR_ANSI_RE.sub("", raw_line[pos:])
            if chunk:
                segments.append((chunk, effective_color(), bold))

        lines.extend(wrap_styled_line(segments, MAX_COLS))

    return lines


def trim_trailing_empty(lines: List[StyledLine]) -> List[StyledLine]:
    out = list(lines)
    while out and not out[-1]:
        out.pop()
    return out


def make_prompt_line(command: str) -> StyledLine:
    return [
        ("qmmughal", PROMPT_USER_FG, True),
        (":", COMMENT_FG, False),
        ("~/mcp-vcr", PROMPT_PATH_FG, True),
        (" $ ", COMMENT_FG, False),
        (command, DEFAULT_FG, False),
    ]


def make_comment_line(text: str) -> StyledLine:
    return [(text, COMMENT_FG, False)]


def run_cmd(args: Sequence[str], stdin_text: str | None = None) -> Tuple[int, str]:
    env = os.environ.copy()
    env["FORCE_COLOR"] = "1"
    env["NO_COLOR"] = ""
    env["CI"] = "1"
    proc = subprocess.run(
        args,
        cwd=ROOT,
        input=stdin_text,
        text=True,
        capture_output=True,
        env=env,
        encoding="utf-8",
        errors="replace",
    )
    combined = proc.stdout
    if proc.stderr.strip():
        combined = f"{combined.rstrip()}\n{proc.stderr.strip()}" if combined.strip() else proc.stderr
    return proc.returncode, combined


def render_frame(
    lines: Sequence[StyledLine],
    scene_label: str,
    status_badge: str,
    status_color: Tuple[int, int, int],
    reg_font: ImageFont.FreeTypeFont,
    bold_font: ImageFont.FreeTypeFont,
    show_cursor: bool = False,
) -> Image.Image:
    img = Image.new("RGB", (WIDTH, HEIGHT), BG_COLOR)
    draw = ImageDraw.Draw(img)

    draw.rectangle([(0, 0), (WIDTH - 1, HEIGHT - 1)], outline=BORDER_COLOR, width=1)
    draw.rectangle([(1, 1), (WIDTH - 2, TITLEBAR_H)], fill=TITLEBAR_COLOR)
    draw.line([(1, TITLEBAR_H), (WIDTH - 2, TITLEBAR_H)], fill=BORDER_COLOR, width=1)

    for cx, color in [(22, (255, 95, 86)), (42, (255, 189, 46)), (62, (39, 201, 63))]:
        draw.ellipse([(cx - 6, 14), (cx + 6, 26)], fill=color)

    title = "mcp-vcr v0.2 — HTTP/SSE, Chaos, Inspect, Audit, Lint & CI Action"
    tb = draw.textbbox((0, 0), title, font=bold_font)
    draw.text(((WIDTH - (tb[2] - tb[0])) // 2, 12), title, font=bold_font, fill=(177, 186, 196))

    bb = draw.textbbox((0, 0), scene_label, font=bold_font)
    bw = bb[2] - bb[0]
    draw.rounded_rectangle([(WIDTH - bw - 28, 9), (WIDTH - 14, 31)], radius=6, fill=HEADER_BG, outline=BORDER_COLOR)
    draw.text((WIDTH - bw - 21, 12), scene_label, font=bold_font, fill=HEADER_FG)

    max_lines = (BODY_BOTTOM - BODY_TOP) // LINE_HEIGHT
    visible = lines[-max_lines:] if len(lines) > max_lines else lines

    y = BODY_TOP
    for idx, line in enumerate(visible):
        x = PADDING_X
        for text, color, is_bold in line:
            font = bold_font if is_bold else reg_font
            draw.text((x, y), text, font=font, fill=color)
            box = draw.textbbox((0, 0), text, font=font)
            x += box[2] - box[0]
        if show_cursor and idx == len(visible) - 1:
            draw.rectangle([(x + 2, y + 2), (x + 10, y + 16)], fill=(121, 192, 255))
        y += LINE_HEIGHT

    draw.line([(1, HEIGHT - 26), (WIDTH - 2, HEIGHT - 26)], fill=BORDER_COLOR, width=1)
    draw.rectangle([(1, HEIGHT - 25), (WIDTH - 2, HEIGHT - 2)], fill=TITLEBAR_COLOR)
    draw.text((PADDING_X, HEIGHT - 20), "github.com/qmmughal/mcp-vcr  |  MIT License", font=reg_font, fill=COMMENT_FG)
    sb = draw.textbbox((0, 0), status_badge, font=bold_font)
    draw.text((WIDTH - (sb[2] - sb[0]) - PADDING_X, HEIGHT - 20), status_badge, font=bold_font, fill=status_color)

    return img


def capture_scenes() -> List[dict]:
    tmp_dir = Path(tempfile.mkdtemp(prefix="mcp-vcr-feat-"))
    http_proc = subprocess.Popen(
        ["node", "examples/demo-http-server.js", "--port", "0"],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    try:
        assert http_proc.stdout is not None
        ready_line = http_proc.stdout.readline().strip()
        match = re.search(r"(http://[^\s]+)", ready_line)
        if not match:
            raise RuntimeError(f"demo-http-server failed to start: {ready_line}")
        http_url = match.group(1)

        # Scene 1: Streamable HTTP Verify
        http_code, http_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "verify",
                "--cassette",
                "examples/demo-cassette.yaml",
                "--target",
                http_url,
            ]
        )
        assert http_code == 0, f"HTTP verify failed: {http_out}"

        # Scene 2: Chaos & Fault Injection
        chaos_in = "\n".join(
            [
                '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo","arguments":{"message":"hello mcp-vcr"}}}',
                '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_weather","arguments":{"city":"Tokyo","units":"celsius"}}}',
            ]
        ) + "\n"
        chaos_code, chaos_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "replay",
                "--cassette",
                "examples/demo-cassette.yaml",
                "--inject-error",
                "get_weather:-32029:Rate limit exceeded",
            ],
            stdin_text=chaos_in,
        )
        assert chaos_code == 0, f"chaos replay failed: {chaos_out}"
        chaos_lines = chaos_out.strip().splitlines()
        chaos_display = (
            "\x1b[32m# Normal tool response (echo, id=1):\x1b[0m\n"
            + (chaos_lines[0] if len(chaos_lines) > 0 else "")
            + "\n\n\x1b[31m# Injected fault response (get_weather, id=2 -> -32029):\x1b[0m\n"
            + (chaos_lines[1] if len(chaos_lines) > 1 else "")
        )

        # Scene 3: Snapshot Update (--update) + Schema Validation
        upd_cassette = tmp_dir / "snapshot.yaml"
        shutil.copyfile(ROOT / "examples" / "demo-cassette.yaml", upd_cassette)
        upd_code, upd_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "verify",
                "--cassette",
                str(upd_cassette),
                "--update",
                "--validate-schema",
                "--",
                "node",
                "examples/demo-server.js",
                "--drift",
            ]
        )
        assert upd_code == 0, f"verify --update failed: {upd_out}"

        # Scene 4: Inspect & Token Bloat Profiler
        insp_code, insp_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "inspect",
                "--cassette",
                "examples/demo-cassette.yaml",
                "--token-budget",
                "300",
            ]
        )
        assert insp_code == 0, f"inspect failed: {insp_out}"

        # Scene 5: Secret Audit & MCP Schema Lint
        audit_code, audit_out = run_cmd(
            ["node", "dist/cli.js", "audit", "--cassette", "examples/demo-cassette.yaml"]
        )
        lint_code, lint_out = run_cmd(
            ["node", "dist/cli.js", "lint", "--cassette", "examples/demo-cassette.yaml"]
        )
        assert audit_code == 0 and lint_code == 0

        # Scene 6: Client Config Wrap + Markdown CI Report
        cfg_path = tmp_dir / "claude_desktop_config.json"
        cfg_path.write_text(
            json.dumps(
                {
                    "mcpServers": {
                        "demo": {
                            "command": "node",
                            "args": ["examples/demo-server.js"],
                        }
                    }
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        wrap_code, wrap_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "wrap",
                "--config",
                str(cfg_path),
                "--server",
                "demo",
                "--cassette",
                "cassettes/demo.yaml",
                "--redact",
                "apiKey",
            ]
        )
        assert wrap_code == 0
        md_code, md_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "verify",
                "--cassette",
                "examples/demo-cassette.yaml",
                "--format",
                "markdown",
                "--",
                "node",
                "examples/demo-server.js",
            ]
        )
        assert md_code == 0

        return [
            {
                "label": "1/6 HTTP/SSE",
                "comment": "# 1. Streamable HTTP / SSE transport verification against remote/local URL",
                "command": f"npx mcp-vcr verify --cassette examples/demo-cassette.yaml --target {http_url}",
                "output": http_out,
                "status": "HTTP VERIFIED (exit 0)",
                "status_color": (63, 185, 80),
                "pause": 2.2,
            },
            {
                "label": "2/6 CHAOS",
                "comment": "# 2. Chaos & fault injection to test AI agent error recovery deterministically",
                "command": 'npx mcp-vcr replay --cassette demo.yaml --inject-error "get_weather:-32029:Rate limit exceeded"',
                "output": chaos_display,
                "status": "FAULT INJECTED (exit 0)",
                "status_color": (210, 153, 34),
                "pause": 2.4,
            },
            {
                "label": "3/6 UPDATE",
                "comment": "# 3. Refresh drifted cassettes in one command while validating MCP schemas",
                "command": "npx mcp-vcr verify --cassette snapshot.yaml --update --validate-schema -- node demo-server.js --drift",
                "output": upd_out,
                "status": "SNAPSHOT UPDATED (exit 0)",
                "status_color": (88, 166, 255),
                "pause": 2.3,
            },
            {
                "label": "4/6 INSPECT",
                "comment": "# 4. Profile payload sizes, LLM context-window token bloat, and redactions",
                "command": "npx mcp-vcr inspect --cassette examples/demo-cassette.yaml --token-budget 300",
                "output": insp_out,
                "status": "PROFILED (exit 0)",
                "status_color": (63, 185, 80),
                "pause": 2.5,
            },
            {
                "label": "5/6 AUDIT+LINT",
                "comment": "# 5. Pre-commit secret leak audit & MCP JSON-RPC 2.0 specification lint",
                "command": "npx mcp-vcr audit --cassette demo.yaml && npx mcp-vcr lint --cassette demo.yaml",
                "output": f"{audit_out.strip()}\n\n{lint_out.strip()}",
                "status": "CLEAN & VALID (exit 0)",
                "status_color": (63, 185, 80),
                "pause": 2.3,
            },
            {
                "label": "6/6 WRAP+CI",
                "comment": "# 6. Auto-wrap Claude/Cursor configs + export Markdown/JUnit CI summaries",
                "command": "npx mcp-vcr wrap --config claude_desktop_config.json --server demo --cassette cassettes/demo.yaml",
                "output": (
                    f"{wrap_out.strip()}\n\n"
                    "\x1b[36m# GitHub Actions Step Summary (--format markdown):\x1b[0m\n"
                    + md_out.strip()
                ),
                "status": "CI READY (exit 0)",
                "status_color": (63, 185, 80),
                "pause": 2.6,
            },
        ]
    finally:
        http_proc.terminate()
        try:
            http_proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            http_proc.kill()
        shutil.rmtree(tmp_dir, ignore_errors=True)


def build_gif() -> None:
    reg_font, bold_font = load_fonts()
    scenes = capture_scenes()

    frames_dir = Path(tempfile.mkdtemp(prefix="mcp-vcr-feat-frames-"))
    try:
        frame_entries: List[Tuple[Path, float]] = []
        frame_idx = 0

        def add_frame(img: Image.Image, duration_sec: float) -> None:
            nonlocal frame_idx
            path = frames_dir / f"frame_{frame_idx:04d}.png"
            img.save(path, format="PNG")
            frame_entries.append((path, duration_sec))
            frame_idx += 1

        for scene in scenes:
            comment_lines = [make_comment_line(scene["comment"])]
            cmd_text: str = scene["command"]

            add_frame(
                render_frame(
                    comment_lines,
                    scene["label"],
                    "READY",
                    COMMENT_FG,
                    reg_font,
                    bold_font,
                    show_cursor=True,
                ),
                0.35,
            )

            step = max(1, len(cmd_text) // 10)
            for end in range(step, len(cmd_text) + step, step):
                typed = cmd_text[:end]
                prompt_lines = wrap_styled_line(make_prompt_line(typed), MAX_COLS)
                add_frame(
                    render_frame(
                        comment_lines + prompt_lines,
                        scene["label"],
                        "TYPING...",
                        (121, 192, 255),
                        reg_font,
                        bold_font,
                        show_cursor=True,
                    ),
                    0.07,
                )

            full_prompt_lines = wrap_styled_line(make_prompt_line(cmd_text), MAX_COLS)
            output_lines = trim_trailing_empty(parse_ansi_lines(scene["output"]))
            combined_lines = comment_lines + full_prompt_lines + [[]] + output_lines

            if len(output_lines) > 10:
                mid = len(output_lines) // 2
                partial = comment_lines + full_prompt_lines + [[]] + output_lines[:mid]
                add_frame(
                    render_frame(
                        partial,
                        scene["label"],
                        "RUNNING...",
                        (210, 153, 34),
                        reg_font,
                        bold_font,
                        show_cursor=False,
                    ),
                    0.22,
                )

            add_frame(
                render_frame(
                    combined_lines,
                    scene["label"],
                    scene["status"],
                    scene["status_color"],
                    reg_font,
                    bold_font,
                    show_cursor=False,
                ),
                scene["pause"],
            )

        concat_file = frames_dir / "frames.txt"
        with concat_file.open("w", encoding="utf-8") as fh:
            for path, dur in frame_entries:
                posix_path = path.as_posix().replace("'", "'\\''")
                fh.write(f"file '{posix_path}'\n")
                fh.write(f"duration {dur:.3f}\n")
            last_posix = frame_entries[-1][0].as_posix().replace("'", "'\\''")
            fh.write(f"file '{last_posix}'\n")

        palette_path = frames_dir / "palette.png"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_file),
                "-vf",
                "palettegen=max_colors=128:stats_mode=diff",
                str(palette_path),
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_file),
                "-i",
                str(palette_path),
                "-lavfi",
                "paletteuse=dither=sierra2_4a:diff_mode=rectangle",
                "-loop",
                "0",
                str(GIF_PATH),
            ],
            check=True,
            capture_output=True,
            text=True,
        )

        size_kb = GIF_PATH.stat().st_size / 1024
        print(f"Generated {GIF_PATH} ({size_kb:.1f} KB, {len(frame_entries)} keyframes)")
    finally:
        shutil.rmtree(frames_dir, ignore_errors=True)


if __name__ == "__main__":
    build_gif()
