#!/usr/bin/env python3
"""Normalize and validate individual PNG animation frames.

The runtime deliberately consumes separate PNG files. This utility keeps those
files on one canvas, produces numeric consistency evidence, and builds a
high-contrast review sheet. It uses Pillow only and never synthesizes poses.
"""

from __future__ import annotations

import argparse
from collections import deque
import hashlib
import json
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont


ALPHA_THRESHOLD = 8
ALPHA_CLEANUP_THRESHOLD = 12
MAX_HEIGHT_DRIFT_RATIO = 0.045
MAX_BASELINE_DRIFT_PX = 10
MAX_CENTER_DRIFT_PX = 18
SAFE_MARGIN_PX = 24
REQUIRED_STATES = ("idle", "walk", "talk", "think", "sleep")
MATTE_MIN_COMPONENT_PX = 80
MATTE_PURE_NEUTRAL_FRACTION = 0.90
MATTE_BRIGHT_FRACTION = 0.85


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def visible_bbox(image: Image.Image) -> tuple[int, int, int, int] | None:
    alpha = image.getchannel("A")
    solid = alpha.point(lambda value: 255 if value >= ALPHA_THRESHOLD else 0)
    return solid.getbbox()


def _green_screen_fraction(image: Image.Image) -> float:
    rgb = image.convert("RGB")
    width, height = rgb.size
    pixels = rgb.load()
    matched = 0
    sampled = 0
    for y in range(0, height, 16):
        for x in range(0, width, 16):
            red, green, blue = pixels[x, y]
            sampled += 1
            matched += int(
                green >= 90
                and green - red >= 45
                and green - blue >= 35
            )
    return matched / max(1, sampled)


def remove_green_chroma(image: Image.Image) -> tuple[Image.Image, int]:
    """Remove global vivid-green chroma, including enclosed hair/arm holes."""

    rgba = image.convert("RGBA")
    pixels = rgba.load()
    width, height = rgba.size
    removed = 0
    for y in range(height):
        for x in range(width):
            red, green, blue, source_alpha = pixels[x, y]
            dominance = green - max(red, blue)
            if green >= 80 and dominance >= 18:
                if dominance >= 55:
                    alpha = 0
                else:
                    alpha = round(source_alpha * (55 - dominance) / 37)
                removed += int(alpha < ALPHA_THRESHOLD)
                if alpha:
                    green = min(green, max(red, blue))
                else:
                    red = green = blue = 0
                pixels[x, y] = (red, green, blue, alpha)
    return rgba, removed


def _neutral_candidate(color: tuple[int, ...]) -> bool:
    red, green, blue = color[:3]
    return min(red, green, blue) >= 170 and max(red, green, blue) - min(
        red, green, blue
    ) <= 28


def _matte_mask(
    image: Image.Image,
) -> tuple[bytearray, int, list[dict[str, Any]]]:
    """Find edge matte plus enclosed checker components without selecting Hanfu white."""

    rgba = image.convert("RGBA")
    width, height = rgba.size
    pixels = rgba.load()
    candidate = bytearray(width * height)
    for y in range(height):
        for x in range(width):
            red, green, blue, alpha = pixels[x, y]
            candidate[y * width + x] = int(
                alpha >= ALPHA_THRESHOLD
                and _neutral_candidate((red, green, blue))
            )

    matte = bytearray(width * height)
    queue: deque[int] = deque()

    def enqueue(index: int) -> None:
        if candidate[index] and not matte[index]:
            matte[index] = 1
            queue.append(index)

    for x in range(width):
        enqueue(x)
        enqueue((height - 1) * width + x)
    for y in range(height):
        enqueue(y * width)
        enqueue(y * width + width - 1)
    while queue:
        index = queue.popleft()
        x = index % width
        y = index // width
        for neighbor in (
            index - 1 if x else -1,
            index + 1 if x + 1 < width else -1,
            index - width if y else -1,
            index + width if y + 1 < height else -1,
        ):
            if neighbor >= 0:
                enqueue(neighbor)
    edge_pixels = sum(matte)

    seen = bytearray(matte)
    internal_components: list[dict[str, Any]] = []
    for start in range(width * height):
        if not candidate[start] or seen[start]:
            continue
        seen[start] = 1
        queue = deque([start])
        component: list[int] = []
        pure_neutral = 0
        bright = 0
        left = width
        top = height
        right = 0
        bottom = 0
        while queue:
            index = queue.popleft()
            component.append(index)
            x = index % width
            y = index // width
            red, green, blue, _ = pixels[x, y]
            pure_neutral += int(max(red, green, blue) - min(red, green, blue) <= 3)
            bright += int(min(red, green, blue) >= 235)
            left = min(left, x)
            top = min(top, y)
            right = max(right, x + 1)
            bottom = max(bottom, y + 1)
            for neighbor in (
                index - 1 if x else -1,
                index + 1 if x + 1 < width else -1,
                index - width if y else -1,
                index + width if y + 1 < height else -1,
            ):
                if (
                    neighbor >= 0
                    and candidate[neighbor]
                    and not seen[neighbor]
                ):
                    seen[neighbor] = 1
                    queue.append(neighbor)
        size = len(component)
        pure_fraction = pure_neutral / size
        bright_fraction = bright / size
        if (
            size >= MATTE_MIN_COMPONENT_PX
            and pure_fraction >= MATTE_PURE_NEUTRAL_FRACTION
            and bright_fraction >= MATTE_BRIGHT_FRACTION
        ):
            for index in component:
                matte[index] = 1
            internal_components.append(
                {
                    "pixels": size,
                    "bbox": [left, top, right, bottom],
                    "pureNeutralFraction": round(pure_fraction, 5),
                    "brightFraction": round(bright_fraction, 5),
                }
            )

    # Remove two antialiased matte rings while dark outlines stop expansion.
    for _ in range(2):
        additions: list[int] = []
        for index, marked in enumerate(matte):
            if not marked:
                continue
            x = index % width
            y = index // width
            for neighbor in (
                index - 1 if x else -1,
                index + 1 if x + 1 < width else -1,
                index - width if y else -1,
                index + width if y + 1 < height else -1,
            ):
                if neighbor < 0 or matte[neighbor]:
                    continue
                nx = neighbor % width
                ny = neighbor // width
                red, green, blue, alpha = pixels[nx, ny]
                if (
                    alpha >= ALPHA_THRESHOLD
                    and min(red, green, blue) >= 180
                    and max(red, green, blue) - min(red, green, blue) <= 55
                    and red + green + blue >= 645
                ):
                    additions.append(neighbor)
        for index in additions:
            matte[index] = 1
    return matte, edge_pixels, internal_components


def remove_baked_neutral_background(
    image: Image.Image,
) -> tuple[Image.Image, int, list[dict[str, Any]]]:
    """Remove a bright, neutral checker/matte connected to the canvas edge.

    Generated white clothing is preserved because its dark outline separates it
    from the edge-connected matte. This is intentionally conservative and is
    followed by black/magenta/white visual QA in the contact sheet.
    """

    rgba = image.convert("RGBA")
    width, height = rgba.size
    matte, edge_pixels, internal_components = _matte_mask(rgba)
    source_alpha = rgba.getchannel("A")
    alpha = Image.new("L", (width, height), 255)
    alpha.putdata(
        [
            0 if marked else source_alpha.getpixel((index % width, index // width))
            for index, marked in enumerate(matte)
        ]
    )
    rgba.putalpha(alpha)
    return rgba, edge_pixels, internal_components


def ensure_real_alpha(
    path: Path,
) -> tuple[Image.Image, bool, int, list[dict[str, Any]]]:
    source = Image.open(path)
    has_real_transparency = "A" in source.getbands() and source.getchannel(
        "A"
    ).getextrema()[0] < 255
    if has_real_transparency:
        return source.convert("RGBA"), False, 0, []
    if _green_screen_fraction(source) >= 0.25:
        cleaned, removed = remove_green_chroma(source)
        return cleaned, True, removed, []
    cleaned, edge_pixels, internal_components = remove_baked_neutral_background(
        source
    )
    return (
        cleaned,
        not has_real_transparency or bool(edge_pixels or internal_components),
        edge_pixels,
        internal_components,
    )


def normalize_frame(
    source: Path,
    destination: Path,
    canvas_size: tuple[int, int],
    target_height: int,
    target_baseline: int,
    preserve_scale: bool = False,
) -> dict[str, Any]:
    source_hash = sha256(source)
    source_image = Image.open(source)
    background_strategy = (
        "native-alpha"
        if "A" in source_image.getbands()
        and source_image.getchannel("A").getextrema()[0] < 255
        else "green-chroma"
        if _green_screen_fraction(source_image) >= 0.25
        else "neutral-matte-fallback"
    )
    image, background_removed, edge_matte_pixels, internal_components = (
        ensure_real_alpha(source)
    )
    bbox = visible_bbox(image)
    if not bbox:
        raise ValueError(f"Frame is blank after background removal: {source}")
    crop = image.crop(bbox)
    canvas_width, canvas_height = canvas_size
    scale = (
        1.0
        if preserve_scale
        else min(
            target_height / crop.height,
            (canvas_width - SAFE_MARGIN_PX * 2) / crop.width,
        )
    )
    output_size = (
        max(1, round(crop.width * scale)),
        max(1, round(crop.height * scale)),
    )
    crop = crop.resize(output_size, Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", canvas_size, (0, 0, 0, 0))
    x = round((canvas_width - crop.width) / 2)
    y = target_baseline - crop.height
    if x < SAFE_MARGIN_PX or y < 0 or y + crop.height > canvas_height:
        raise ValueError(
            f"Normalized frame does not fit safely: {source} -> {(x, y, *output_size)}"
        )
    canvas.alpha_composite(crop, (x, y))
    # Hidden RGB causes fringes after interpolation; transparent pixels must be zero.
    red, green, blue, alpha = canvas.split()
    alpha = alpha.point(
        lambda value: 0 if value < ALPHA_CLEANUP_THRESHOLD else value
    )
    clear = Image.new("L", canvas.size, 0)
    visible = alpha.point(lambda value: 255 if value else 0)
    red = Image.composite(red, clear, visible)
    green = Image.composite(green, clear, visible)
    blue = Image.composite(blue, clear, visible)
    canvas = Image.merge("RGBA", (red, green, blue, alpha))
    destination.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(destination, format="PNG", optimize=True)
    return {
        "source": str(source),
        "sourceSha256": source_hash,
        "destination": str(destination),
        "destinationSha256": sha256(destination),
        "backgroundRemoved": background_removed,
        "backgroundStrategy": background_strategy,
        "edgeMattePixelsRemoved": edge_matte_pixels,
        "internalMatteComponentsRemoved": internal_components,
        "sourceBbox": list(bbox),
        "scale": round(scale, 6),
        "preserveScale": preserve_scale,
    }


def frame_metrics(path: Path, canonical: dict[str, float]) -> dict[str, Any]:
    source = Image.open(path)
    mode = source.mode
    image = source.convert("RGBA")
    alpha = image.getchannel("A")
    bbox = visible_bbox(image)
    width, height = image.size
    border_alpha = 0
    for x in range(width):
        border_alpha += int(alpha.getpixel((x, 0)) >= ALPHA_THRESHOLD)
        border_alpha += int(alpha.getpixel((x, height - 1)) >= ALPHA_THRESHOLD)
    for y in range(1, height - 1):
        border_alpha += int(alpha.getpixel((0, y)) >= ALPHA_THRESHOLD)
        border_alpha += int(alpha.getpixel((width - 1, y)) >= ALPHA_THRESHOLD)

    errors: list[str] = []
    warnings: list[str] = []
    _, matte_edge_pixels, internal_matte_components = _matte_mask(image)
    if mode != "RGBA":
        errors.append(f"expected RGBA, got {mode}")
    if [width, height] != [canonical["width"], canonical["canvasHeight"]]:
        errors.append(
            f"canvas differs from canonical: {width}x{height}"
        )
    if alpha.getextrema()[0] != 0:
        errors.append("no fully transparent pixels")
    if not bbox:
        errors.append("blank frame")
        return {
            "file": path.name,
            "size": [width, height],
            "mode": mode,
            "errors": errors,
            "warnings": warnings,
        }
    left, top, right, bottom = bbox
    content_width = right - left
    content_height = bottom - top
    center_x = (left + right) / 2
    height_drift = abs(content_height - canonical["height"]) / canonical["height"]
    baseline_drift = abs(bottom - canonical["baseline"])
    center_drift = abs(center_x - canonical["centerX"])
    if height_drift > MAX_HEIGHT_DRIFT_RATIO:
        errors.append(f"content height drift {height_drift:.1%}")
    if baseline_drift > MAX_BASELINE_DRIFT_PX:
        errors.append(f"baseline drift {baseline_drift}px")
    if center_drift > MAX_CENTER_DRIFT_PX:
        errors.append(f"horizontal center drift {center_drift:.1f}px")
    if border_alpha:
        errors.append(f"{border_alpha} visible pixels touch the canvas edge")
    if matte_edge_pixels:
        errors.append(f"{matte_edge_pixels} neutral matte pixels remain at canvas edge")
    if internal_matte_components:
        warnings.append(
            f"{len(internal_matte_components)} enclosed bright-neutral components require visual review"
        )

    return {
        "file": path.name,
        "sha256": sha256(path),
        "size": [width, height],
        "mode": mode,
        "alphaExtrema": list(alpha.getextrema()),
        "bbox": list(bbox),
        "contentWidth": content_width,
        "contentHeight": content_height,
        "baseline": bottom,
        "centerX": round(center_x, 2),
        "heightDriftRatio": round(height_drift, 5),
        "baselineDriftPx": baseline_drift,
        "centerDriftPx": round(center_drift, 2),
        "visibleCanvasEdgePixels": border_alpha,
        "neutralMatteEdgePixels": matte_edge_pixels,
        "internalMatteComponents": internal_matte_components,
        "errors": errors,
        "warnings": warnings,
    }


def checkerboard(size: tuple[int, int], step: int = 16) -> Image.Image:
    image = Image.new("RGBA", size, "#f8fafc")
    draw = ImageDraw.Draw(image)
    for y in range(0, size[1], step):
        for x in range(0, size[0], step):
            if (x // step + y // step) % 2:
                draw.rectangle((x, y, x + step - 1, y + step - 1), fill="#dbe3ec")
    return image


def make_contact_sheet(
    states: dict[str, list[str]], assets_dir: Path, output: Path
) -> None:
    thumb_size = (128, 192)
    label_height = 26
    backgrounds = (
        ("checker", None),
        ("black", "#050505"),
        ("magenta", "#ff00c8"),
    )
    columns = max(len(frames) for frames in states.values())
    width = 150 + columns * thumb_size[0]
    group_height = label_height + len(backgrounds) * thumb_size[1]
    height = 48 + len(states) * group_height
    sheet = Image.new("RGBA", (width, height), "#eef2f7")
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    draw.text((12, 12), "Animation QA: checker / black / magenta", fill="#172033", font=font)
    y = 48
    for state, frames in states.items():
        draw.rectangle((0, y, width, y + label_height), fill="#cbd5e1")
        draw.text((12, y + 7), f"{state}: {len(set(frames))} unique / {len(frames)} refs", fill="#172033", font=font)
        y += label_height
        for background_name, color in backgrounds:
            draw.text((8, y + 8), background_name, fill="#172033", font=font)
            for column, filename in enumerate(frames):
                panel = (
                    checkerboard(thumb_size)
                    if color is None
                    else Image.new("RGBA", thumb_size, color)
                )
                frame = Image.open(assets_dir / filename).convert("RGBA")
                frame.thumbnail((thumb_size[0] - 8, thumb_size[1] - 18), Image.Resampling.LANCZOS)
                position = (
                    (thumb_size[0] - frame.width) // 2,
                    thumb_size[1] - frame.height - 14,
                )
                panel.alpha_composite(frame, position)
                ImageDraw.Draw(panel).text((4, 2), filename, fill="#facc15" if color == "#050505" else "#172033", font=font)
                sheet.alpha_composite(panel, (150 + column * thumb_size[0], y))
            y += thumb_size[1]
    output.parent.mkdir(parents=True, exist_ok=True)
    sheet.convert("RGB").save(output, format="PNG", optimize=True)


def make_zoom_qa_sheet(
    filenames: list[str], assets_dir: Path, output: Path
) -> None:
    panel_size = (384, 576)
    label_height = 28
    width = panel_size[0] * 3
    row_height = panel_size[1] + label_height
    sheet = Image.new("RGB", (width, row_height * len(filenames)), "#111827")
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    for row, filename in enumerate(filenames):
        y = row * row_height
        frame = Image.open(assets_dir / filename).convert("RGBA")
        frame = frame.resize(panel_size, Image.Resampling.LANCZOS)
        alpha = frame.getchannel("A")
        panels = (
            Image.new("RGBA", panel_size, "#050505"),
            Image.new("RGBA", panel_size, "#ff00c8"),
            Image.new("RGBA", panel_size, "#050505"),
        )
        panels[0].alpha_composite(frame)
        panels[1].alpha_composite(frame)
        panels[2].alpha_composite(
            Image.merge("RGBA", (alpha, alpha, alpha, Image.new("L", panel_size, 255)))
        )
        for column, (label, panel) in enumerate(
            zip(("black", "magenta", "alpha"), panels, strict=True)
        ):
            x = column * panel_size[0]
            sheet.paste(panel.convert("RGB"), (x, y + label_height))
            draw.text(
                (x + 8, y + 8),
                f"{filename} · {label}",
                fill="#f8fafc",
                font=font,
            )
    output.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(output, format="PNG", optimize=True)


def parse_normalize(value: str) -> tuple[Path, str]:
    source, separator, filename = value.partition("=")
    if not separator or not source or not filename:
        raise argparse.ArgumentTypeError("expected SOURCE=FILENAME")
    return Path(source), filename


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--assets-dir", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--canonical", default="idle_1.png")
    parser.add_argument("--normalize", action="append", default=[], type=parse_normalize)
    parser.add_argument("--normalize-fixed", action="append", default=[], type=parse_normalize)
    parser.add_argument("--normalize-existing", action="store_true")
    parser.add_argument("--report-json", type=Path, required=True)
    parser.add_argument("--contact-sheet", type=Path, required=True)
    parser.add_argument("--zoom-sheet", type=Path)
    args = parser.parse_args()

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    states: dict[str, list[str]] = manifest["states"]
    canonical_path = args.assets_dir / args.canonical
    canonical_image = Image.open(canonical_path).convert("RGBA")
    canonical_bbox = visible_bbox(canonical_image)
    if not canonical_bbox:
        raise ValueError("Canonical frame is blank")
    canvas_size = canonical_image.size
    canonical_target = {
        "width": canvas_size[0],
        "canvasHeight": canvas_size[1],
        "height": canonical_bbox[3] - canonical_bbox[1],
        "baseline": canonical_bbox[3],
        "centerX": canvas_size[0] / 2,
    }

    previous_provenance: list[dict[str, Any]] = []
    if args.report_json.is_file():
        try:
            previous_report = json.loads(args.report_json.read_text(encoding="utf-8"))
            previous_provenance = previous_report.get("provenance", [])
        except (OSError, json.JSONDecodeError):
            previous_provenance = []
    provenance: list[dict[str, Any]] = []
    if args.normalize_existing:
        existing = sorted({filename for frames in states.values() for filename in frames})
        for filename in existing:
            path = args.assets_dir / filename
            provenance.append(
                normalize_frame(
                    path,
                    path,
                    canvas_size,
                    int(canonical_target["height"]),
                    int(canonical_target["baseline"]),
                )
            )
    for source, filename in args.normalize:
        provenance.append(
            normalize_frame(
                source,
                args.assets_dir / filename,
                canvas_size,
                int(canonical_target["height"]),
                int(canonical_target["baseline"]),
            )
        )
    for source, filename in args.normalize_fixed:
        provenance.append(
            normalize_frame(
                source,
                args.assets_dir / filename,
                canvas_size,
                int(canonical_target["height"]),
                int(canonical_target["baseline"]),
                preserve_scale=True,
            )
        )

    if not provenance:
        provenance = previous_provenance

    referenced = [filename for frames in states.values() for filename in frames]
    errors: list[str] = []
    warnings: list[str] = []
    for state in REQUIRED_STATES:
        if state not in states or not states[state]:
            errors.append(f"missing required state: {state}")
    for state, frames in states.items():
        if len(frames) != len(set(frames)):
            warnings.append(f"state '{state}' repeats files; use suggestedLoops for timing repeats")
        for filename in frames:
            basename = Path(filename).name
            if not basename.startswith(f"{state}_") and basename != f"{state}.png":
                warnings.append(f"state '{state}' uses unexpected filename: {filename}")
            if not (args.assets_dir / filename).is_file():
                errors.append(f"missing referenced frame: {filename}")
    for state, loop in manifest.get("suggestedLoops", {}).items():
        for filename in loop:
            if filename not in states.get(state, []):
                errors.append(f"loop '{state}' references a non-state frame: {filename}")

    metrics = [
        frame_metrics(args.assets_dir / filename, canonical_target)
        for filename in sorted(set(referenced))
        if (args.assets_dir / filename).is_file()
    ]
    for metric in metrics:
        errors.extend(f"{metric['file']}: {error}" for error in metric["errors"])
        warnings.extend(f"{metric['file']}: {warning}" for warning in metric["warnings"])

    if not provenance and args.report_json.is_file():
        try:
            previous = json.loads(args.report_json.read_text(encoding="utf-8"))
            provenance = previous.get("provenance", [])
        except (OSError, ValueError, TypeError):
            pass

    report = {
        "ok": not errors,
        "canonical": args.canonical,
        "canvasSize": list(canvas_size),
        "targets": canonical_target,
        "thresholds": {
            "heightDriftRatio": MAX_HEIGHT_DRIFT_RATIO,
            "baselineDriftPx": MAX_BASELINE_DRIFT_PX,
            "centerDriftPx": MAX_CENTER_DRIFT_PX,
            "matteMinComponentPx": MATTE_MIN_COMPONENT_PX,
            "mattePureNeutralFraction": MATTE_PURE_NEUTRAL_FRACTION,
            "matteBrightFraction": MATTE_BRIGHT_FRACTION,
        },
        "stateCounts": {
            state: {"unique": len(set(frames)), "references": len(frames)}
            for state, frames in states.items()
        },
        "provenance": provenance,
        "frames": metrics,
        "warnings": sorted(set(warnings)),
        "errors": sorted(set(errors)),
    }
    args.report_json.parent.mkdir(parents=True, exist_ok=True)
    args.report_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    make_contact_sheet(states, args.assets_dir, args.contact_sheet)
    if args.zoom_sheet:
        new_frames = list(states.get("walk", [])) + [
            filename
            for filename in states.get("think", [])
            if filename != "think.png"
        ]
        make_zoom_qa_sheet(new_frames, args.assets_dir, args.zoom_sheet)
    print(json.dumps({"ok": report["ok"], "errors": len(errors), "warnings": len(warnings), "report": str(args.report_json), "contactSheet": str(args.contact_sheet), "zoomSheet": str(args.zoom_sheet) if args.zoom_sheet else None}))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
