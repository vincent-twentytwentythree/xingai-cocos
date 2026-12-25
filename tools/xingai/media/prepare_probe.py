"""Generate original browser test media and stage an OFL-licensed test font."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess

from verify import convert, ffmpeg

ROOT = Path(__file__).resolve().parents[3]


def prepare(output, font, notice):
    fixture = output / "fixture"
    fixture.mkdir(parents=True)
    for directory in ("audio/bgm", "audio/se", "fonts", "gfx", "video"):
        (fixture / directory).mkdir(parents=True)
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:duration=0.2",
           fixture / "audio/bgm/18.mp3")
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=661:duration=0.15",
           fixture / "audio/se/se15.wav")
    ffmpeg("-f", "lavfi", "-i", "testsrc=size=96x64:rate=1", "-frames:v", "1",
           fixture / "gfx/sample.png")

    text = notice.read_text()
    if "SIL OPEN FONT LICENSE" not in text:
        raise ValueError("The supplied font notice does not identify the OFL")
    shutil.copy2(font, fixture / "fonts/sample.otf")
    shutil.copy2(notice, fixture / "fonts/OFL.txt")
    variants = {}
    for name, color in (("first", "red"), ("second", "green"), ("third", "blue")):
        key = f"video/{name}.mkv"
        variant = f"video/{name}.webm"
        ffmpeg("-f", "lavfi", "-i", f"testsrc2=size=96x64:rate=20:duration=1,drawbox=color={color}:t=fill:w=20:h=20",
               "-f", "lavfi", "-i", "sine=frequency=550:duration=1",
               "-c:v", "ffv1", "-c:a", "pcm_s16le", fixture / key)
        variants.update(convert(fixture / key, fixture / variant, key, variant)["variants"])
    (fixture / "variants.json").write_text(json.dumps(variants, indent=2) + "\n")

    subprocess.run([
        "node", str(ROOT / "node_modules/typescript/bin/tsc"),
        "--target", "ES2022", "--module", "ES2022", "--moduleResolution", "Bundler",
        "--strict", "--skipLibCheck", "--lib", "ES2022,DOM,DOM.Iterable",
        "--rootDir", "assets/scripts", "--outDir", str(output / "compiled"),
        *map(str, sorted((ROOT / "assets/scripts/adapters/xingai/media").glob("*.ts"))),
    ], cwd=ROOT, check=True, timeout=30)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("font", type=Path)
    parser.add_argument("notice", type=Path)
    options = parser.parse_args()
    prepare(options.output.resolve(), options.font, options.notice)
