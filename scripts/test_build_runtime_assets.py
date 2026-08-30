from __future__ import annotations

import io
import json
from pathlib import Path
import tempfile
import unittest

from PIL import Image

from scripts.build_runtime_assets import build_payloads, write_or_check


class RuntimeAssetPipelineTests(unittest.TestCase):
    def test_builds_deterministic_alpha_webp_and_detects_stale_output(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            masters = root / "masters"
            masters.mkdir()
            for name, color in (("idle.png", (255, 0, 0, 180)), ("talk.png", (0, 0, 255, 220))):
                image = Image.new("RGBA", (64, 96), (0, 0, 0, 0))
                for x in range(16, 48):
                    for y in range(12, 96):
                        image.putpixel((x, y), color)
                image.save(masters / name, format="PNG")
            manifest = {
                "id": "pipeline-test",
                "name": "Pipeline Test",
                "displayName": "Pipeline Test",
                "version": "1",
                "defaultState": "idle",
                "states": {
                    "idle": ["masters/idle.png"],
                    "talk": ["masters/talk.png"],
                },
                "suggestedLoops": {"idle": ["masters/idle.png"]},
            }
            (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

            payloads, runtime_manifest, report = build_payloads(root)
            self.assertEqual(runtime_manifest["totals"]["frameCount"], 2)
            frame = runtime_manifest["frames"]["masters/idle.png"]
            self.assertEqual(frame["sourceMode"], "manifest_master")
            self.assertEqual(frame["canonicalMasterPath"], "masters/idle.png")
            for density, expected_size in (("1x", (256, 384)), ("2x", (512, 768))):
                encoded = payloads[f"runtime/{density}/idle.webp"]
                with Image.open(io.BytesIO(encoded)) as image:
                    self.assertEqual(image.size, expected_size)
                    self.assertIn("A", image.getbands())
                self.assertEqual(
                    frame["variants"][density]["estimatedDecodedBytes"],
                    expected_size[0] * expected_size[1] * 4,
                )

            report_path = root / "phase2-runtime-assets.json"
            write_or_check(root, payloads, report, report_path, check=False)
            write_or_check(root, payloads, report, report_path, check=True)
            (root / "runtime/1x/idle.webp").write_bytes(b"stale")
            with self.assertRaisesRegex(RuntimeError, "Runtime assets are stale"):
                write_or_check(root, payloads, report, report_path, check=True)


if __name__ == "__main__":
    unittest.main()
