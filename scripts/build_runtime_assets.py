#!/usr/bin/env python3
"""Build deterministic, runtime-sized WebP frames from Remi master PNGs."""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
import io
import json
from pathlib import Path
import sys
from typing import Any

from PIL import Image, features


SCRIPT_VERSION = 1
DENSITIES = {"1x": (256, 384), "2x": (512, 768)}


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def ordered_unique(values: list[str]) -> list[str]:
    return list(dict.fromkeys(values))


@dataclass(frozen=True)
class MasterFrame:
    frame_id: str
    source_path: Path
    source_relative: str
    canonical_master: str
    source_mode: str


def resolve_master(pack_dir: Path, frame_id: str) -> MasterFrame:
    normalized = frame_id.replace("\\", "/")
    if normalized.startswith("/") or ".." in Path(normalized).parts:
        raise ValueError(f"Unsafe frame path in manifest: {frame_id}")
    declared = pack_dir / normalized
    canonical = pack_dir / "masters" / Path(normalized).name
    if declared.is_file() and normalized.startswith("masters/"):
        source, mode = declared, "manifest_master"
    elif canonical.is_file():
        source, mode = canonical, "canonical_master_fallback"
    elif declared.is_file():
        source, mode = declared, "legacy_root_fallback"
    else:
        raise FileNotFoundError(f"Missing master frame for {frame_id}")
    return MasterFrame(
        frame_id=frame_id,
        source_path=source,
        source_relative=source.relative_to(pack_dir).as_posix(),
        canonical_master=f"masters/{Path(normalized).name}",
        source_mode=mode,
    )


def encode_runtime_frame(source: Image.Image, size: tuple[int, int]) -> bytes:
    rgba = source.convert("RGBA")
    if rgba.size[0] <= 0 or rgba.size[1] <= 0:
        raise ValueError("Master frame has invalid dimensions")
    scale = min(size[0] / rgba.width, size[1] / rgba.height)
    resized_size = (
        max(1, round(rgba.width * scale)),
        max(1, round(rgba.height * scale)),
    )
    resized = rgba.resize(resized_size, Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", size, (0, 0, 0, 0))
    offset = ((size[0] - resized.width) // 2, size[1] - resized.height)
    canvas.alpha_composite(resized, offset)
    output = io.BytesIO()
    canvas.save(output, format="WEBP", lossless=True, method=6, exact=True)
    return output.getvalue()


def json_bytes(payload: dict[str, Any]) -> bytes:
    return (json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()


def build_payloads(pack_dir: Path) -> tuple[dict[str, bytes], dict[str, Any], dict[str, Any]]:
    manifest_path = pack_dir / "manifest.json"
    source_manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    state_mapping = {
        "states": source_manifest.get("states", {}),
        "suggestedLoops": source_manifest.get("suggestedLoops", {}),
    }
    frame_ids = ordered_unique(
        [
            frame
            for mapping in state_mapping.values()
            for frames in mapping.values()
            for frame in frames
        ]
    )
    if not frame_ids:
        raise ValueError("Manifest does not reference any frames")
    masters = [resolve_master(pack_dir, frame_id) for frame_id in frame_ids]
    basenames = [Path(master.frame_id).stem for master in masters]
    if len(basenames) != len(set(basenames)):
        raise ValueError("Runtime frame basenames must be unique")

    payloads: dict[str, bytes] = {}
    frame_metadata: dict[str, Any] = {}
    master_sizes: set[tuple[int, int]] = set()
    total_master_bytes = 0
    total_master_decode = 0
    totals_by_density = {
        density: {"compressedBytes": 0, "estimatedDecodedBytes": 0}
        for density in DENSITIES
    }
    for master in masters:
        source_bytes = master.source_path.read_bytes()
        total_master_bytes += len(source_bytes)
        with Image.open(io.BytesIO(source_bytes)) as opened:
            image = opened.convert("RGBA")
        alpha_min, _ = image.getchannel("A").getextrema()
        if alpha_min == 255:
            raise ValueError(f"Master frame has no transparent pixels: {master.frame_id}")
        master_sizes.add(image.size)
        total_master_decode += image.width * image.height * 4
        variants: dict[str, Any] = {}
        for density, size in DENSITIES.items():
            relative = f"runtime/{density}/{Path(master.frame_id).stem}.webp"
            encoded = encode_runtime_frame(image, size)
            payloads[relative] = encoded
            decoded = size[0] * size[1] * 4
            variants[density] = {
                "path": relative,
                "sha256": sha256_bytes(encoded),
                "width": size[0],
                "height": size[1],
                "compressedBytes": len(encoded),
                "estimatedDecodedBytes": decoded,
            }
            totals_by_density[density]["compressedBytes"] += len(encoded)
            totals_by_density[density]["estimatedDecodedBytes"] += decoded
        states = sorted(
            state
            for state, frames in source_manifest.get("states", {}).items()
            if master.frame_id in frames
        )
        frame_metadata[master.frame_id] = {
            "canonicalMasterPath": master.canonical_master,
            "sourcePath": master.source_relative,
            "sourceMode": master.source_mode,
            "masterSha256": sha256_bytes(source_bytes),
            "masterWidth": image.width,
            "masterHeight": image.height,
            "masterBytes": len(source_bytes),
            "masterEstimatedDecodedBytes": image.width * image.height * 4,
            "states": states,
            "variants": variants,
        }
    if len(master_sizes) != 1:
        raise ValueError(f"Master canvases must match, got: {sorted(master_sizes)}")

    runtime_manifest: dict[str, Any] = {
        "schemaVersion": 1,
        "generatorVersion": SCRIPT_VERSION,
        "encoder": {"format": "lossless-webp", "pillow": Image.__version__},
        "pack": {
            key: source_manifest[key]
            for key in ("id", "name", "displayName", "version", "defaultState")
            if key in source_manifest
        },
        "sourceManifestSha256": sha256_file(manifest_path),
        "densities": {
            density: {"width": size[0], "height": size[1]}
            for density, size in DENSITIES.items()
        },
        "stateMapping": state_mapping,
        "frames": frame_metadata,
        "totals": {
            "frameCount": len(masters),
            "masterCompressedBytes": total_master_bytes,
            "masterEstimatedDecodedBytes": total_master_decode,
            "runtime": totals_by_density,
        },
    }
    default_state = source_manifest.get("defaultState", "idle")
    state_memory: dict[str, Any] = {}
    for state, frames in source_manifest.get("states", {}).items():
        unique = ordered_unique(frames)
        state_memory[state] = {
            density: len(unique) * size[0] * size[1] * 4
            for density, size in DENSITIES.items()
        }
    report: dict[str, Any] = {
        "schemaVersion": 1,
        "packId": source_manifest.get("id"),
        "sourceManifestSha256": runtime_manifest["sourceManifestSha256"],
        "pipeline": {
            "masterPolicy": "manifest masters/*.png; legacy root fallback is transitional",
            "runtimeCanvases": runtime_manifest["densities"],
            "resize": "contain, bottom-center, Lanczos; never stretched",
            "encoding": "lossless WebP with alpha",
        },
        "mapping": [
            {
                "manifestFrame": frame_id,
                "master": frame_metadata[frame_id]["canonicalMasterPath"],
                "actualSource": frame_metadata[frame_id]["sourcePath"],
                "sourceMode": frame_metadata[frame_id]["sourceMode"],
                "runtime1x": frame_metadata[frame_id]["variants"]["1x"]["path"],
                "runtime2x": frame_metadata[frame_id]["variants"]["2x"]["path"],
            }
            for frame_id in frame_ids
        ],
        "memory": {
            "masterAllFramesDecodedBytes": total_master_decode,
            "runtimeAllFramesDecodedBytes": {
                density: values["estimatedDecodedBytes"]
                for density, values in totals_by_density.items()
            },
            "runtimeStateFamilyDecodedBytes": state_memory,
            "startupPreferredState": default_state,
            "loaderPolicy": (
                "predecode current state family only; keep at most two state URL families in "
                "LRU metadata; Image objects are released after decode"
            ),
            "note": (
                "RGBA estimates are width × height × 4. Browser decode caches are implementation "
                "defined, so these are planning bounds rather than measured resident memory."
            ),
        },
        "totals": runtime_manifest["totals"],
    }
    payloads["runtime/runtime-manifest.json"] = json_bytes(runtime_manifest)
    return payloads, runtime_manifest, report


def write_or_check(
    pack_dir: Path, payloads: dict[str, bytes], report: dict[str, Any], report_path: Path, check: bool
) -> None:
    expected_paths = {pack_dir / relative for relative in payloads}
    if check:
        mismatches = [
            str(path)
            for path, data in ((pack_dir / relative, data) for relative, data in payloads.items())
            if not path.is_file() or path.read_bytes() != data
        ]
        expected_report = json_bytes(report)
        if not report_path.is_file() or report_path.read_bytes() != expected_report:
            mismatches.append(str(report_path))
        if mismatches:
            raise RuntimeError("Runtime assets are stale: " + ", ".join(mismatches))
        return

    for relative, data in payloads.items():
        destination = pack_dir / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
    for density in DENSITIES:
        runtime_dir = pack_dir / "runtime" / density
        for stale in runtime_dir.glob("*.webp"):
            if stale not in expected_paths:
                stale.unlink()
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_bytes(json_bytes(report))


def parse_args() -> argparse.Namespace:
    repository = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--pack-dir",
        type=Path,
        default=repository / "src/assets/pets/remi_hanfu",
    )
    parser.add_argument(
        "--report",
        type=Path,
        default=repository / "reports/phase2-runtime-assets.json",
    )
    parser.add_argument("--check", action="store_true")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if not features.check("webp"):
        raise RuntimeError("This Pillow build does not include WebP support")
    payloads, _, report = build_payloads(args.pack_dir.resolve())
    write_or_check(
        args.pack_dir.resolve(), payloads, report, args.report.resolve(), args.check
    )
    print(f"{'Verified' if args.check else 'Built'} {len(payloads) - 1} runtime frames")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"runtime asset pipeline failed: {error}", file=sys.stderr)
        raise
