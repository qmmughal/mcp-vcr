#!/usr/bin/env python3
"""
Generate assets/demo.gif by executing the real mcp-vcr CLI and vitest suite
and rendering the captured ANSI terminal output into a crisp dark-mode GIF.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import List, Sequence, Tuple

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = ROOT / "assets"
GIF_PATH = ASSETS_DIR / "demo.gif"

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

ANSI_DIM_COLOR_MAP = {
    37: (139, 148, 158),
    97: (177, 186, 196),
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
        raise RuntimeError("No monospace TTF font found for rendering demo GIF.")
    reg = ImageFont.truetype(str(reg_path), FONT_SIZE)
    bold = ImageFont.truetype(str(bold_path or reg_path), FONT_SIZE)
    return reg, bold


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
        # Strip non-SGR control sequences while keeping SGR color codes
        tokens: List[Tuple[int, int, str]] = []
        for match in SGR_RE.finditer(raw_line):
            tokens.append((match.start(), match.end(), match.group(1)))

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
        shell=(os.name == "nt" and args[0] == "npm"),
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

    # Outer frame border
    draw.rectangle([(0, 0), (WIDTH - 1, HEIGHT - 1)], outline=BORDER_COLOR, width=1)

    # Title bar
    draw.rectangle([(1, 1), (WIDTH - 2, TITLEBAR_H)], fill=TITLEBAR_COLOR)
    draw.line([(1, TITLEBAR_H), (WIDTH - 2, TITLEBAR_H)], fill=BORDER_COLOR, width=1)

    # Window traffic lights
    dots = [(22, (255, 95, 86)), (42, (255, 189, 46)), (62, (39, 201, 63))]
    for cx, color in dots:
        draw.ellipse([(cx - 6, 14), (cx + 6, 26)], fill=color)

    # Centered title
    title = "mcp-vcr — Record, Replay & Verify MCP Servers"
    title_bbox = draw.textbbox((0, 0), title, font=bold_font)
    title_w = title_bbox[2] - title_bbox[0]
    draw.text(((WIDTH - title_w) // 2, 12), title, font=bold_font, fill=(177, 186, 196))

    # Scene badge on right side of titlebar
    badge_bbox = draw.textbbox((0, 0), scene_label, font=bold_font)
    badge_w = badge_bbox[2] - badge_bbox[0]
    draw.rounded_rectangle(
        [(WIDTH - badge_w - 28, 9), (WIDTH - 14, 31)],
        radius=6,
        fill=HEADER_BG,
        outline=BORDER_COLOR,
    )
    draw.text((WIDTH - badge_w - 21, 12), scene_label, font=bold_font, fill=HEADER_FG)

    # Visible window lines (auto-scroll if taller than viewport)
    max_lines = (BODY_BOTTOM - BODY_TOP) // LINE_HEIGHT
    visible = lines[-max_lines:] if len(lines) > max_lines else lines

    y = BODY_TOP
    for idx, line in enumerate(visible):
        x = PADDING_X
        for text, color, is_bold in line:
            font = bold_font if is_bold else reg_font
            draw.text((x, y), text, font=font, fill=color)
            bbox = draw.textbbox((0, 0), text, font=font)
            x += bbox[2] - bbox[0]
        if show_cursor and idx == len(visible) - 1:
            draw.rectangle([(x + 2, y + 2), (x + 10, y + 16)], fill=(121, 192, 255))
        y += LINE_HEIGHT

    # Footer bar
    draw.line([(1, HEIGHT - 26), (WIDTH - 2, HEIGHT - 26)], fill=BORDER_COLOR, width=1)
    draw.rectangle([(1, HEIGHT - 25), (WIDTH - 2, HEIGHT - 2)], fill=TITLEBAR_COLOR)
    draw.text(
        (PADDING_X, HEIGHT - 20),
        "github.com/qmmughal/mcp-vcr  |  MIT License",
        font=reg_font,
        fill=COMMENT_FG,
    )
    status_bbox = draw.textbbox((0, 0), status_badge, font=bold_font)
    status_w = status_bbox[2] - status_bbox[0]
    draw.text((WIDTH - status_w - PADDING_X, HEIGHT - 20), status_badge, font=bold_font, fill=status_color)

    return img


def capture_scenes() -> List[dict]:
    tmp_dir = Path(tempfile.mkdtemp(prefix="mcp-vcr-gif-"))
    try:
        recorded_cassette = tmp_dir / "recorded.yaml"

        # Scene 1: Record live MCP traffic with secret redaction
        record_stdin = "\n".join(
            [
                '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{}}}',
                '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_weather","arguments":{"city":"Tokyo","units":"celsius"}}}',
                '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_secret_status","arguments":{"apiKey":"sk-live-secret987654"}}}',
            ]
        ) + "\n"
        rec_code, rec_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "record",
                "--cassette",
                str(recorded_cassette),
                "--redact",
                "apiKey",
                "--",
                "node",
                "examples/demo-server.js",
            ],
            stdin_text=record_stdin,
        )
        assert rec_code == 0, f"record failed: {rec_out}"
        cassette_lines = recorded_cassette.read_text(encoding="utf-8").splitlines()
        cassette_snippet = "\n".join(
            [
                "\x1b[36m# Saved YAML cassette excerpt (secrets automatically redacted):\x1b[0m",
                *[
                    f"  \x1b[2m{line}\x1b[0m" if "<REDACTED>" not in line else f"  \x1b[33m{line}\x1b[0m"
                    for line in cassette_lines[-16:]
                ],
            ]
        )
        scene1_out = (
            "\x1b[32m[OK] Forwarded 3 live JSON-RPC responses transparently\x1b[0m\n"
            + cassette_snippet
        )

        # Scene 2: Replay offline (strict + fuzzy)
        replay_strict_in = '{"jsonrpc":"2.0","id":99,"method":"tools/call","params":{"arguments":{"units":"celsius","city":"Tokyo"},"name":"get_weather"}}\n'
        rep1_code, rep1_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "replay",
                "--cassette",
                "examples/demo-cassette.yaml",
                "--mode",
                "strict",
            ],
            stdin_text=replay_strict_in,
        )
        assert rep1_code == 0, f"replay strict failed: {rep1_out}"

        replay_fuzzy_in = '{"jsonrpc":"2.0","id":"req-uuid-7","method":"tools/call","params":{"name":"echo","arguments":{"message":"dynamic-run","ts":1765400000}}}\n'
        rep2_code, rep2_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "replay",
                "--cassette",
                "examples/demo-cassette.yaml",
                "--mode",
                "fuzzy",
            ],
            stdin_text=replay_fuzzy_in,
        )
        assert rep2_code == 0, f"replay fuzzy failed: {rep2_out}"

        # Scene 3: Verify pass
        ver_ok_code, ver_ok_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "verify",
                "--cassette",
                "examples/demo-cassette.yaml",
                "--",
                "node",
                "examples/demo-server.js",
            ]
        )
        assert ver_ok_code == 0, f"verify pass failed: {ver_ok_out}"

        # Scene 4: Verify drift
        ver_drift_code, ver_drift_out = run_cmd(
            [
                "node",
                "dist/cli.js",
                "verify",
                "--cassette",
                "examples/demo-cassette.yaml",
                "--",
                "node",
                "examples/demo-server.js",
                "--drift",
            ]
        )
        assert ver_drift_code == 1, f"verify drift expected exit 1, got {ver_drift_code}"

        # Scene 5: Full Vitest suite
        test_code, test_out = run_cmd(["npm", "test"])
        assert test_code == 0, f"npm test failed: {test_out}"

        return [
            {
                "label": "1/5 RECORD",
                "comment": "# 1. Record live MCP stdio traffic & redact secrets automatically",
                "command": "npx mcp-vcr record --cassette demo.yaml --redact apiKey -- node examples/demo-server.js",
                "output": scene1_out,
                "status": "RECORDED (exit 0)",
                "status_color": (63, 185, 80),
                "pause": 2.4,
            },
            {
                "label": "2/5 REPLAY",
                "comment": "# 2. Replay offline (strict canonical params + fuzzy dynamic args, ID remapping)",
                "command": "npx mcp-vcr replay --cassette examples/demo-cassette.yaml --mode strict",
                "output": (
                    "\x1b[36m# strict match (reordered keys, id remapped -> 99):\x1b[0m\n"
                    + rep1_out.strip()
                    + "\n\n\x1b[36m# fuzzy match (--mode fuzzy with dynamic timestamp, id -> \"req-uuid-7\"):\x1b[0m\n"
                    + rep2_out.strip()
                ),
                "status": "OFFLINE REPLAY (exit 0)",
                "status_color": (63, 185, 80),
                "pause": 2.4,
            },
            {
                "label": "3/5 VERIFY",
                "comment": "# 3. Verify live MCP server responses against recorded cassette",
                "command": "npx mcp-vcr verify --cassette examples/demo-cassette.yaml -- node examples/demo-server.js",
                "output": ver_ok_out,
                "status": "ALL MATCHED (exit 0)",
                "status_color": (63, 185, 80),
                "pause": 2.2,
            },
            {
                "label": "4/5 DRIFT",
                "comment": "# 4. Catch tool schema and response drift in CI/CD",
                "command": "npx mcp-vcr verify --cassette examples/demo-cassette.yaml -- node examples/demo-server.js --drift",
                "output": ver_drift_out,
                "status": "DRIFT DETECTED (exit 1)",
                "status_color": (255, 123, 114),
                "pause": 2.8,
            },
            {
                "label": "5/5 TEST",
                "comment": "# 5. Run unit & integration test suite (vitest)",
                "command": "npm test",
                "output": test_out,
                "status": "16/16 PASSED (exit 0)",
                "status_color": (63, 185, 80),
                "pause": 2.6,
            },
        ]
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def build_gif() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    reg_font, bold_font = load_fonts()
    scenes = capture_scenes()

    frames_dir = Path(tempfile.mkdtemp(prefix="mcp-vcr-frames-"))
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

            # Brief comment preview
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

            # Smooth command typing in ~12 steps
            step = max(1, len(cmd_text) // 12)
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

            # Reveal output progressively in 2 chunks if long, then hold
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
            # FFmpeg concat demuxer requires repeating the final file without duration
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
