"""Stage, publish or verify a local package for Cocos Creator."""

import argparse
import json
from pathlib import Path
import sys

from .inputs import read_inventory
from .publish import import_content
from .verify import verify_package


ROOT = Path(__file__).resolve().parents[3]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT.parent / "xingai-godot/game/assets")
    parser.add_argument("--inventory", type=Path, default=ROOT / ".xingai/inventory.json")
    parser.add_argument("--output", type=Path, default=ROOT / "assets/resources/xingai")
    parser.add_argument("--verify", action="store_true", help="Check all packaged ranges without opening the source")
    args = parser.parse_args()
    try:
        inventory = read_inventory(args.inventory)
        if args.verify:
            result = verify_package(args.output, inventory)
        else:
            result = import_content(args.source, args.output, ROOT / ".xingai/staging", inventory)
    except (OSError, ValueError) as error:
        print(f"Xingai import failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
