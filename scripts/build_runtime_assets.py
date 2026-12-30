"""Validate Remi's registered rows and encode one transparent WebP per action."""

from __future__ import annotations

import argparse
import io
import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1] / "frontend/assets/pets/remi_hanfu"
WIDTH, HEIGHT = 336, 448


def validate_row(image: Image.Image, timeline: list[list[int]]) -> int:
    if image.height != HEIGHT or image.width % WIDTH or "A" not in image.getbands():
        raise ValueError("expected a transparent strip with 336 x 448 cells")
    count = image.width // WIDTH
    if not timeline or any(not isinstance(ms, int) or ms <= 0 for _, ms in timeline):
        raise ValueError("invalid frame duration")
    if {index for index, _ in timeline} != set(range(count)):
        raise ValueError("timeline must cover exactly the available frames")
    for index in range(count):
        x = index * WIDTH
        alpha = image.getchannel("A").crop((x, 0, x + WIDTH, HEIGHT))
        box = alpha.getbbox()
        if not box or min(box[0], box[1], WIDTH - box[2], HEIGHT - box[3]) < 4:
            raise ValueError(f"empty or clipped frame {index}")
        if abs(box[3] - (HEIGHT - 16)) > 2 or box[3] - box[1] < HEIGHT * 0.77:
            raise ValueError(f"unexpected baseline or scale in frame {index}")
    return count


def build(root: Path, check: bool = False) -> tuple[int, int]:
    manifest = json.loads((root / "manifest.json").read_text())
    output = root / "runtime"
    if not check:
        output.mkdir(exist_ok=True)
    if manifest["states"].keys() != manifest["timelines"].keys():
        raise ValueError("each state must have a timeline")
    frames = total_bytes = 0
    for state, timeline in manifest["timelines"].items():
        [source] = manifest["states"][state]
        target = output / (state + ".webp")
        with Image.open(root / source) as image:
            frames += validate_row(image, timeline)
            buffer = io.BytesIO()
            image.save(buffer, format="WEBP", quality=94, method=6, alpha_quality=100)
            encoded = buffer.getvalue()
            with Image.open(io.BytesIO(encoded)) as runtime:
                validate_row(runtime, timeline)
                if runtime.getchannel("A").tobytes() != image.getchannel("A").tobytes():
                    raise ValueError(f"alpha changed in {state}")
        if check:
            if not target.is_file() or target.read_bytes() != encoded:
                raise RuntimeError(f"Runtime assets are stale: {target}")
        else:
            target.write_bytes(encoded)
        total_bytes += len(encoded)
    extra = {p.stem for p in output.glob("*.webp")} - manifest["states"].keys()
    if extra:
        raise ValueError(f"unreferenced action strips: {sorted(extra)}")
    return frames, total_bytes


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    count, size = build(ROOT, args.check)
    print(f"{count} registered frames, {size:,} WebP bytes")
