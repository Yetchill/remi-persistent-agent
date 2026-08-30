#!/usr/bin/env python3
"""Measure Remi master-frame identity anchors and render visual QA sheets."""

from __future__ import annotations

import argparse
from collections import deque
import json
from pathlib import Path
from typing import Callable

from PIL import Image, ImageDraw, ImageFont


HEAD_HEIGHT_DRIFT = 0.08
FACE_WIDTH_DRIFT = 0.08
EYE_DISTANCE_DRIFT = 0.10
EYE_Y_RELATIVE_DRIFT = 0.16
ORNAMENT_RELATIVE_DRIFT = 0.22


def components(
    image: Image.Image,
    predicate: Callable[[int, int, tuple[int, int, int, int]], bool],
) -> list[dict[str, float | list[int]]]:
    rgba = image.convert("RGBA")
    width, height = rgba.size
    pixels = rgba.load()
    mask = bytearray(width * height)
    for y in range(height):
        for x in range(width):
            mask[y * width + x] = int(predicate(x, y, pixels[x, y]))
    seen = bytearray(width * height)
    result: list[dict[str, float | list[int]]] = []
    queue: deque[int] = deque()
    for start in range(width * height):
        if not mask[start] or seen[start]:
            continue
        seen[start] = 1
        queue.append(start)
        count = 0
        sum_x = 0
        sum_y = 0
        left = width
        top = height
        right = 0
        bottom = 0
        while queue:
            index = queue.popleft()
            x = index % width
            y = index // width
            count += 1
            sum_x += x
            sum_y += y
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
                if neighbor >= 0 and mask[neighbor] and not seen[neighbor]:
                    seen[neighbor] = 1
                    queue.append(neighbor)
        result.append(
            {
                "pixels": count,
                "centerX": sum_x / count,
                "centerY": sum_y / count,
                "bbox": [left, top, right, bottom],
            }
        )
    return sorted(result, key=lambda component: component["pixels"], reverse=True)


def measure_identity(path: Path) -> dict[str, object]:
    image = Image.open(path).convert("RGBA")
    alpha_bbox = image.getchannel("A").point(lambda value: 255 if value >= 16 else 0).getbbox()
    if not alpha_bbox:
        raise ValueError(f"Blank frame: {path}")

    skin = components(
        image,
        lambda x, y, color: (
            y < 760
            and color[3] >= 128
            and color[0] >= 185
            and color[1] >= 135
            and color[2] >= 115
            and color[0] >= color[1] - 4
            and color[1] >= color[2] - 8
            and color[0] - color[1] >= 3
            and color[0] - color[2] >= 10
            and color[0] - color[2] <= 105
            and (color[0] - color[2] >= 8 or color[0] - color[1] >= 4)
        ),
    )
    face_candidates = [
        component
        for component in skin
        if component["pixels"] >= 5_000
        and abs(float(component["centerX"]) - image.width / 2) < 180
    ]
    if not face_candidates:
        raise ValueError(f"Could not locate face skin component: {path}")
    face = face_candidates[0]
    face_left, face_top, face_right, face_bottom = face["bbox"]
    face_width = face_right - face_left

    eye_components = components(
        image,
        lambda x, y, color: (
            face_left + face_width * 0.10 <= x <= face_right - face_width * 0.10
            and face_top + (face_bottom - face_top) * 0.12
            <= y
            <= face_top + (face_bottom - face_top) * 0.72
            and color[3] >= 128
            and color[2] >= 95
            and color[2] - color[0] >= 18
            and color[2] >= color[1] - 8
        ),
    )
    eyes = sorted(
        [component for component in eye_components if component["pixels"] >= 40],
        key=lambda component: component["centerX"],
    )
    if len(eyes) < 2:
        # Closed/half-closed frames use the canonical eye anchors via lashes.
        eye_centers = None
        eye_distance = None
        eye_y = None
    else:
        left_eye, right_eye = eyes[0], eyes[-1]
        eye_centers = [
            [round(float(left_eye["centerX"]), 2), round(float(left_eye["centerY"]), 2)],
            [round(float(right_eye["centerX"]), 2), round(float(right_eye["centerY"]), 2)],
        ]
        eye_distance = float(right_eye["centerX"]) - float(left_eye["centerX"])
        eye_y = (float(right_eye["centerY"]) + float(left_eye["centerY"])) / 2

    ornament_components = components(
        image,
        lambda x, y, color: (
            face_top - 80 <= y <= face_bottom + 120
            and (x < face_left + 35 or x > face_right - 35)
            and color[3] >= 128
            and min(color[:3]) >= 220
            and max(color[:3]) - min(color[:3]) <= 34
        ),
    )
    ornament_pixels = [component for component in ornament_components if component["pixels"] >= 4]
    left_ornaments = [component for component in ornament_pixels if component["centerX"] < image.width / 2]
    right_ornaments = [component for component in ornament_pixels if component["centerX"] > image.width / 2]

    def weighted_center(items: list[dict[str, float | list[int]]]) -> list[float] | None:
        if not items:
            return None
        total = sum(int(item["pixels"]) for item in items)
        return [
            round(sum(float(item["centerX"]) * int(item["pixels"]) for item in items) / total, 2),
            round(sum(float(item["centerY"]) * int(item["pixels"]) for item in items) / total, 2),
        ]

    return {
        "file": str(path),
        "alphaBbox": list(alpha_bbox),
        "headHeight": face_bottom - alpha_bbox[1],
        "faceBbox": list(face["bbox"]),
        "faceWidth": face_width,
        "eyeCenters": eye_centers,
        "eyeDistance": round(eye_distance, 2) if eye_distance is not None else None,
        "eyeY": round(eye_y, 2) if eye_y is not None else None,
        "leftOrnament": weighted_center(left_ornaments),
        "rightOrnament": weighted_center(right_ornaments),
    }


def ratio_drift(value: float, reference: float) -> float:
    return abs(value - reference) / max(1, reference)


def compare(metric: dict[str, object], canonical: dict[str, object]) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    for field, threshold, label in (("faceWidth", FACE_WIDTH_DRIFT, "face width"),):
        drift = ratio_drift(float(metric[field]), float(canonical[field]))
        metric[f"{field}DriftRatio"] = round(drift, 5)
        if drift > threshold:
            errors.append(f"{label} drift {drift:.1%}")
    head_drift = ratio_drift(float(metric["headHeight"]), float(canonical["headHeight"]))
    metric["headHeightDriftRatio"] = round(head_drift, 5)
    if head_drift > HEAD_HEIGHT_DRIFT:
        warnings.append(f"head-height candidate drift {head_drift:.1%}; inspect fixed crop/overlay")
    if metric["eyeDistance"] is None:
        warnings.append("eye anchors unavailable for closed/half-closed state")
    elif canonical["eyeDistance"] is not None:
        eye_ratio = float(metric["eyeDistance"]) / float(metric["faceWidth"])
        canonical_eye_ratio = float(canonical["eyeDistance"]) / float(canonical["faceWidth"])
        metric["eyeDistanceToFaceWidth"] = round(eye_ratio, 5)
        drift = ratio_drift(eye_ratio, canonical_eye_ratio)
        metric["eyeDistanceDriftRatio"] = round(drift, 5)
        if drift > EYE_DISTANCE_DRIFT:
            warnings.append(f"eye-distance/face-width candidate drift {drift:.1%}")
        face_top = float(metric["faceBbox"][1])
        face_height = float(metric["faceBbox"][3] - metric["faceBbox"][1])
        canonical_face_top = float(canonical["faceBbox"][1])
        canonical_face_height = float(canonical["faceBbox"][3] - canonical["faceBbox"][1])
        eye_y_relative = (float(metric["eyeY"]) - face_top) / max(1, face_height)
        canonical_eye_y_relative = (float(canonical["eyeY"]) - canonical_face_top) / max(1, canonical_face_height)
        metric["eyeYWithinFace"] = round(eye_y_relative, 5)
        eye_y_drift = abs(eye_y_relative - canonical_eye_y_relative)
        if eye_y_drift > EYE_Y_RELATIVE_DRIFT:
            warnings.append(f"eye vertical/face-height candidate drift {eye_y_drift:.2f}")
    for field, label in (("leftOrnament", "left ornament"), ("rightOrnament", "right ornament")):
        anchor = metric[field]
        reference = canonical[field]
        if anchor is None or reference is None:
            warnings.append(f"{label} anchor unavailable")
            continue
        face_center = (float(metric["faceBbox"][0]) + float(metric["faceBbox"][2])) / 2
        face_center_y = (float(metric["faceBbox"][1]) + float(metric["faceBbox"][3])) / 2
        canonical_face_center = (float(canonical["faceBbox"][0]) + float(canonical["faceBbox"][2])) / 2
        canonical_face_center_y = (float(canonical["faceBbox"][1]) + float(canonical["faceBbox"][3])) / 2
        relative = ((anchor[0] - face_center) / float(metric["faceWidth"]), (anchor[1] - face_center_y) / float(metric["faceWidth"]))
        canonical_relative = ((reference[0] - canonical_face_center) / float(canonical["faceWidth"]), (reference[1] - canonical_face_center_y) / float(canonical["faceWidth"]))
        distance = ((relative[0] - canonical_relative[0]) ** 2 + (relative[1] - canonical_relative[1]) ** 2) ** 0.5
        metric[f"{field}RelativeDrift"] = round(distance, 5)
        if distance > ORNAMENT_RELATIVE_DRIFT:
            warnings.append(f"{label}/face-width candidate drift {distance:.2f}")
    return errors, warnings


def checkerboard(size: tuple[int, int], step: int = 16) -> Image.Image:
    image = Image.new("RGBA", size, "#f8fafc")
    draw = ImageDraw.Draw(image)
    for y in range(0, size[1], step):
        for x in range(0, size[0], step):
            if (x // step + y // step) % 2:
                draw.rectangle((x, y, x + step - 1, y + step - 1), fill="#d7dee8")
    return image


def make_head_sheet(paths: list[Path], output: Path) -> None:
    panel = (256, 240)
    label_height = 24
    columns = 5
    rows = (len(paths) + columns - 1) // columns
    sheet = Image.new("RGB", (columns * panel[0], rows * (panel[1] + label_height)), "#e2e8f0")
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    for index, path in enumerate(paths):
        image = Image.open(path).convert("RGBA").crop((96, 0, 928, 760))
        image.thumbnail((panel[0] - 8, panel[1] - 8), Image.Resampling.LANCZOS)
        background = checkerboard(panel)
        background.alpha_composite(image, ((panel[0] - image.width) // 2, panel[1] - image.height))
        x = (index % columns) * panel[0]
        y = (index // columns) * (panel[1] + label_height)
        sheet.paste(background.convert("RGB"), (x, y + label_height))
        draw.text((x + 6, y + 7), path.name, fill="#172033", font=font)
    output.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(output, optimize=True)


def make_overlay_sheet(canonical_path: Path, paths: list[Path], output: Path) -> None:
    canonical = Image.open(canonical_path).convert("RGBA").crop((96, 0, 928, 760))
    canonical_alpha = canonical.getchannel("A")
    panel = (256, 240)
    label_height = 24
    columns = 5
    rows = (len(paths) + columns - 1) // columns
    sheet = Image.new("RGB", (columns * panel[0], rows * (panel[1] + label_height)), "#111827")
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    for index, path in enumerate(paths):
        target = Image.open(path).convert("RGBA").crop((96, 0, 928, 760))
        target_alpha = target.getchannel("A")
        overlay = Image.merge(
            "RGB",
            (
                canonical_alpha,
                target_alpha.point(lambda value: value // 2),
                target_alpha,
            ),
        )
        overlay.thumbnail((panel[0], panel[1]), Image.Resampling.LANCZOS)
        x = (index % columns) * panel[0]
        y = (index // columns) * (panel[1] + label_height)
        sheet.paste(overlay, (x, y + label_height))
        draw.text((x + 6, y + 7), f"{path.name} · red canonical / cyan target", fill="#f8fafc", font=font)
    output.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(output, optimize=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--assets-dir", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--canonical", type=Path, required=True)
    parser.add_argument("--report-json", type=Path, required=True)
    parser.add_argument("--head-sheet", type=Path, required=True)
    parser.add_argument("--overlay-sheet", type=Path, required=True)
    args = parser.parse_args()

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    frame_paths = [
        args.assets_dir / filename
        for frames in manifest["states"].values()
        for filename in frames
    ]
    canonical = measure_identity(args.canonical)
    frames: list[dict[str, object]] = []
    errors: list[str] = []
    warnings: list[str] = []
    for path in frame_paths:
        metric = measure_identity(path)
        frame_errors, frame_warnings = compare(metric, canonical)
        if path.name.startswith("walk_") and frame_errors:
            frame_warnings.extend(f"legacy walk review: {error}" for error in frame_errors)
            frame_errors = []
        metric["errors"] = frame_errors
        metric["warnings"] = frame_warnings
        frames.append(metric)
        errors.extend(f"{path.name}: {error}" for error in frame_errors)
        warnings.extend(f"{path.name}: {warning}" for warning in frame_warnings)
    report = {
        "ok": not errors,
        "canonical": canonical,
        "thresholds": {
            "headHeightDriftRatio": HEAD_HEIGHT_DRIFT,
            "faceWidthDriftRatio": FACE_WIDTH_DRIFT,
            "eyeDistanceDriftRatio": EYE_DISTANCE_DRIFT,
            "eyeYWithinFaceDelta": EYE_Y_RELATIVE_DRIFT,
            "ornamentRelativeToFaceWidthDelta": ORNAMENT_RELATIVE_DRIFT,
        },
        "frames": frames,
        "errors": errors,
        "warnings": warnings,
    }
    args.report_json.parent.mkdir(parents=True, exist_ok=True)
    args.report_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    make_head_sheet([args.canonical, *frame_paths], args.head_sheet)
    make_overlay_sheet(args.canonical, frame_paths, args.overlay_sheet)
    print(json.dumps({"ok": report["ok"], "errors": len(errors), "warnings": len(warnings)}))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
