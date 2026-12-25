"""Prepare verified browser variants of the local package's OGV movies."""
from importlib import import_module
import json
from pathlib import Path
import tempfile

from tools.xingai.media.verify import SETTINGS, convert, sha

package = import_module("tools.xingai.import.package")
ROOT = Path(__file__).resolve().parents[2]
CONTENT = ROOT / "assets/resources/xingai"


def build():
    boot = json.loads((CONTENT / "boot.json").read_bytes())
    base = CONTENT / "packages" / boot["generation"]
    catalog = json.loads((base / "index/video.json").read_bytes())
    entries = {k: v for k, v in boot["files"].items() if k.startswith("video/")}
    entries.update(catalog["files"])
    if set(entries) != {"video/logo.ogv", "video/open.ogv", "video/end.ogv"}:
        raise ValueError("Review changed source movie list")
    cache = ROOT / ".xingai/web-video" / boot["generation"]
    cache.mkdir(parents=True, exist_ok=True)
    variants = {}
    for key, entry in entries.items():
        path = base / "data" / (entry["shard"] + ".bin")
        if entry["offset"] or sha(path) != entry["sha256"]:
            raise ValueError(f"Expected one verified source movie per shard: {key}")
        name = Path(key).stem
        output = cache / (name + ".webm")
        if output.exists():
            record = json.loads(output.with_suffix(".json").read_bytes())
            if (sha(output) != record["output"]["sha256"] or record["settings"] != SETTINGS
                    or record["source"]["sha256"] != entry["sha256"]):
                raise ValueError(f"Stale variant at {output}")
        else:
            record = convert(path, output, key, f"video/{name}.webm")
        variants.update(record["variants"])
        print(key, record["output"]["bytes"], record["output"]["duration"], flush=True)

    target = CONTENT / "webvideo"
    if target.exists():
        if (json.loads((target / "index.json").read_bytes())["generation"] == boot["generation"]
                and all(sha(target / (v.stem + ".bin")) == sha(v) for v in cache.glob("*.webm"))):
            return
        raise ValueError("Installed movie variants differ. Back up webvideo and retry.")
    with tempfile.TemporaryDirectory(dir=cache) as scratch:
        staged = Path(scratch) / target.name
        staged.mkdir()
        for path in cache.glob("*.webm"):
            item = staged / (path.stem + ".bin")
            item.write_bytes(path.read_bytes())
            package.metadata(item, "webvideo/" + item.name, "buffer")
        package.json_asset(staged / "index.json", "webvideo/index.json",
                           {"generation": boot["generation"], "variants": variants})
        package.metadata(target, "webvideo", "directory")
        staged.rename(target)


if __name__ == "__main__":
    build()
