import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from scripts.build_runtime_assets import HEIGHT, ROOT, WIDTH, build, validate_row


class RuntimeAssetPipelineTests(unittest.TestCase):
    def test_deterministic_alpha_and_stale_detection(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = ROOT / "strips/wave.png"
            (root / "wave.png").write_bytes(source.read_bytes())
            manifest = {"states": {"wave": ["wave.png"]},
                        "timelines": {"wave": [[i, 140] for i in range(4)]}}
            (root / "manifest.json").write_text(json.dumps(manifest))
            self.assertEqual(build(root)[0], 4)
            build(root, check=True)
            (root / "runtime/wave.webp").write_bytes(b"stale")
            with self.assertRaisesRegex(RuntimeError, "Runtime assets are stale"):
                build(root, check=True)

    def test_rejects_unplayable_or_clipped_frames(self):
        with Image.open(ROOT / "strips/idle.png") as image:
            frame = image.crop((0, 0, WIDTH, HEIGHT))
            with self.assertRaisesRegex(ValueError, "timeline"):
                validate_row(frame, [[1, 500]])
            with self.assertRaisesRegex(ValueError, "duration"):
                validate_row(frame, [[0, 0]])
            clipped = image.crop((0, 24, WIDTH, HEIGHT + 24))
            with self.assertRaisesRegex(ValueError, "clipped"):
                validate_row(clipped, [[0, 500]])


if __name__ == "__main__":
    unittest.main()
