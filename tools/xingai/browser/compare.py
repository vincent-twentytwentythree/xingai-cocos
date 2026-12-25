"""Compare matching 960×720 title frames in decoded RGB space."""

import json
from pathlib import Path
import sys

from PIL import Image, ImageChops, ImageStat


ROOT = Path(__file__).resolve().parents[3]
REFERENCE = ROOT / ".xingai/reference/player/accept"
SIZE = (960, 720)


def image(path):
    with Image.open(path) as source:
        return source.convert("RGB")


def metrics(diff):
    stat = ImageStat.Stat(diff)
    channels = diff.split()
    maximum = ImageChops.lighter(ImageChops.lighter(channels[0], channels[1]), channels[2])
    bins = maximum.histogram()
    count = sum(bins)
    return {
        "meanAbsoluteRgb": [round(number, 3) for number in stat.mean],
        "rootMeanSquareRgb": [round(number, 3) for number in stat.rms],
        "exactPixels": bins[0],
        "withinEightLevels": sum(bins[:9]),
        "pixels": count,
        "differenceBounds": maximum.getbbox(),
    }


def review(directory):
    capture = json.loads((REFERENCE.parent / "capture.json").read_text())
    frames = {
        "provided": image(ROOT / "example.png").crop((56, 66, 1016, 786)),
        "godot": image(REFERENCE / "title.png"),
        "godot-hover": image(REFERENCE / "title-hover.png"),
        "web": image(directory / "web.png"),
        "web-hover": image(directory / "web-hover.png"),
        "preview": image(directory / "preview.png"),
        "preview-hover": image(directory / "preview-hover.png"),
    }
    for name, frame in frames.items():
        if frame.size != SIZE:
            raise ValueError(f"{name}: expected {SIZE}, got {frame.size}")
    for name in ("provided", "godot", "godot-hover"):
        frames[name].save(directory / f"{name}.png")

    comparisons = {}
    for left, right in [("provided", "godot"), ("provided", "web"), ("provided", "preview"),
                        ("godot", "web"), ("godot", "preview"), ("preview", "web"),
                        ("godot-hover", "web-hover"), ("godot-hover", "preview-hover"),
                        ("preview-hover", "web-hover")]:
        name = f"{left}-vs-{right}"
        diff = ImageChops.difference(frames[left], frames[right])
        diff.point(lambda value: min(255, value * 4)).save(directory / f"diff-{name}.png")
        comparisons[name] = metrics(diff)
    bands = ((0, 0, 960, 60), (0, 660, 960, 720))
    report = {
        "viewport": SIZE,
        "providedCrop": [56, 66, 960, 720],
        "godotCapture": str(REFERENCE.relative_to(ROOT)),
        "godotVersion": capture["godot"],
        "sourceRevision": capture["revision"],
        "inventoryDigest": capture["digest"],
        "differenceImageGain": 4,
        "blackBands": {key: [frame.crop(band).getbbox() is None for band in bands]
                       for key, frame in frames.items()},
        "comparisons": comparisons,
    }
    (directory / "visual-report.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    review(Path(sys.argv[1]))
