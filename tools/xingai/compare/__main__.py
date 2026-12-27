"""Compare normalized reference and runtime checkpoint files from the command line."""

import argparse
import json
from pathlib import Path
import re

from .differences import compare_traces
from .traces import load_trace, read_json
from ..report import add_arguments, emit_report


ROOT = Path(__file__).resolve().parents[3]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("expected", type=Path, nargs="?", help="Reference trace JSON")
    parser.add_argument("actual", type=Path, nargs="?", help="Replay trace JSON")
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument("--batch", help="Compare evidence for one inventory batch")
    scope.add_argument("--scenario", help="Compare evidence for one inventory scenario")
    scope.add_argument("--all", action="store_true", help="Compare evidence for all inventoried scenarios")
    add_arguments(parser)
    parser.add_argument("--inventory", type=Path, default=ROOT / ".xingai/inventory.json",
                        help="Current inventory manifest used to reject stale traces")
    parser.add_argument("--revision", help="Current source revision to check in addition to comparing trace revisions")
    parser.add_argument("--route", help="Route label for legacy Godot log arrays")
    parser.add_argument("--legacy-capture", type=Path,
                        help="Capture metadata for legacy arrays with revision and inventoryDigest")
    parser.add_argument("--require-fixture", action="store_true",
                        help="Require provenance, initial state and input tape on both traces")
    args = parser.parse_args()
    if args.batch or args.scenario or args.all:
        if args.expected or args.actual or args.route or args.legacy_capture or args.require_fixture or args.revision:
            parser.error("Batch and scenario selection use the evidence contract without trace arguments")
        return emit_report(args)
    if not args.expected or not args.actual:
        parser.error("Supply both traces or select --batch, --scenario or --all")
    try:
        inventory = read_json(args.inventory)
        digest = inventory.get("digest") if isinstance(inventory, dict) else None
        if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError(f"{args.inventory}: expected inventory digest")
        expected = load_trace(args.expected, legacy_capture=args.legacy_capture, route=args.route)
        actual = load_trace(args.actual, legacy_capture=args.legacy_capture, route=args.route)
        mismatch = compare_traces(expected, actual, inventory_digest=digest, source_revision=args.revision,
                                  require_fixture=args.require_fixture)
    except (OSError, ValueError) as error:
        print(json.dumps({"status": "invalid_input", "error": str(error)}, ensure_ascii=False, indent=2))
        return 2
    result = {"status": "different" if mismatch else "matched", "route": expected["route"],
              "sourceRevision": expected.get("sourceRevision"), "inventoryDigest": expected.get("inventoryDigest")}
    if mismatch:
        result["difference"] = mismatch
    else:
        result["checkpoints"] = len(expected["checkpoints"])
        result["fixtureBound"] = all(expected.get(field) is not None
                                     for field in ("sourceRevision", "inventoryDigest", "initialState", "inputs"))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(mismatch is not None)


if __name__ == "__main__":
    raise SystemExit(main())
