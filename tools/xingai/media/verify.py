"""Inspect or transcode local video files and report their measured stream metadata."""
import argparse
from fractions import Fraction
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

SETTINGS = [
    "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0",
    "-pix_fmt", "yuv420p", "-threads:v", "1", "-c:a", "libopus", "-b:a", "96k",
    "-map_metadata", "-1", "-fflags", "+bitexact",
]


def sha(path):
    with path.open("rb") as stream:
        digest = sha256()
        while block := stream.read(1024 * 1024):
            digest.update(block)
        return digest.hexdigest()


def ffmpeg(*args):
    subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-xerror", *map(str, args)],
        check=True, timeout=600,
    )


def duration(value):
    if value in (None, "N/A"):
        return None
    if ":" not in value:
        return float(value)
    hours, minutes, seconds = value.split(":")
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def inspect(path):
    raw = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
        timeout=120,
    )
    data = json.loads(raw)
    streams = []
    for stream in data["streams"]:
        kind = stream["codec_type"]
        if kind not in {"video", "audio"}:
            continue
        row = {
            "type": kind,
            "codec": stream["codec_name"],
            "start": float(stream.get("start_time", 0)),
            "duration": duration(stream.get("duration") or stream.get("tags", {}).get("DURATION")),
        }
        if kind == "video":
            row.update(width=stream["width"], height=stream["height"],
                       sampleAspect=stream.get("sample_aspect_ratio", "1:1"),
                       frameRate=stream["avg_frame_rate"])
        streams.append(row)
    if not any(stream["type"] == "video" for stream in streams):
        raise ValueError(f"{path.name} has no video stream")
    ffmpeg("-i", path, "-map", "0:v:0", "-map", "0:a:0?", "-f", "null", "-")
    return {"name": path.name, "bytes": path.stat().st_size, "sha256": sha(path),
            "duration": duration(data["format"].get("duration")), "streams": streams}


def aspect(value):
    if value in {"N/A", "0:1"}:
        return Fraction(1)
    return Fraction(value.replace(":", "/"))


def verify_conversion(before, after):
    if [stream["type"] for stream in before["streams"]] != [stream["type"] for stream in after["streams"]]:
        raise ValueError("Video or audio stream layout changed")
    for source, converted in zip(before["streams"], after["streams"]):
        if source["type"] != "video":
            continue
        if (source["width"], source["height"], aspect(source["sampleAspect"])) != (
            converted["width"], converted["height"], aspect(converted["sampleAspect"]),
        ):
            raise ValueError("Video dimensions or aspect changed")
    video = next(stream for stream in before["streams"] if stream["type"] == "video")
    frame_rate = Fraction(video["frameRate"])
    tolerance = max(0.1, 2 / frame_rate) if frame_rate else 0.1
    if any(info["duration"] is None for info in (before, after)):
        raise ValueError("Could not measure duration")
    if abs(before["duration"] - after["duration"]) > tolerance:
        raise ValueError("Container durations differ")
    if len(before["streams"]) == 2:
        relative_start = [info["streams"][1]["start"] - info["streams"][0]["start"]
                          for info in (before, after)]
        if abs(relative_start[1] - relative_start[0]) > tolerance:
            raise ValueError("Relative audio/video start changed")
        if all(stream["duration"] is not None for info in (before, after) for stream in info["streams"]):
            relative_end = [info["streams"][1]["start"] + info["streams"][1]["duration"]
                            - info["streams"][0]["start"] - info["streams"][0]["duration"]
                            for info in (before, after)]
            if abs(relative_end[1] - relative_end[0]) > tolerance:
                raise ValueError("Relative audio/video end changed")
    return float(tolerance)


def convert(source, output, source_key, variant_key):
    output = output.resolve()
    report = output.with_suffix(".json")
    if output.suffix != ".webm":
        raise ValueError("Converted video needs a .webm output path")
    if output.exists() or report.exists():
        raise FileExistsError(f"Output or media report already exists: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    before = inspect(source)
    with TemporaryDirectory(prefix=".media-", dir=output.parent) as directory:
        generated = Path(directory) / output.name
        # Theora can encode a held final frame without another decoded packet.
        # Preserve that hold up to the video stream end, including when audio runs longer.
        video = next(stream for stream in before["streams"] if stream["type"] == "video")
        filters = []
        if video["codec"] == "theora" and video["duration"] and Fraction(video["frameRate"]):
            filters = ["-vf", f"fps={video['frameRate']},tpad=stop_mode=clone:stop=-1,trim=duration={video['duration']}"]
        ffmpeg("-i", source, *filters, *SETTINGS, generated)
        after = inspect(generated)
        tolerance = verify_conversion(before, after)
        record = {
            "source": before, "output": after, "settings": SETTINGS,
            "tool": subprocess.check_output(["ffmpeg", "-version"], text=True, timeout=10).splitlines()[0],
            "toleranceSeconds": tolerance,
            "variants": {source_key: [{"key": variant_key, "type": 'video/webm; codecs="vp9, opus"'}]},
        }
        staged_report = generated.with_suffix(".json")
        staged_report.write_text(json.dumps(record, indent=2) + "\n")
        os.link(generated, output)
        try:
            os.link(staged_report, report)
        except OSError:
            output.unlink()
            raise
    return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    inspect_parser = commands.add_parser("inspect", help="Fully decode inputs and report metadata")
    inspect_parser.add_argument("inputs", type=Path, nargs="+")
    convert_parser = commands.add_parser("convert", help="Create a checked VP9/Opus WebM variant")
    convert_parser.add_argument("input", type=Path)
    convert_parser.add_argument("output", type=Path)
    convert_parser.add_argument("--key", required=True)
    convert_parser.add_argument("--variant-key", required=True)
    options = parser.parse_args()
    if options.command == "inspect":
        data = [inspect(path.resolve(strict=True)) for path in options.inputs]
    else:
        data = convert(options.input.resolve(strict=True), options.output, options.key, options.variant_key)
    print(json.dumps(data, indent=2))


if __name__ == "__main__":
    main()
