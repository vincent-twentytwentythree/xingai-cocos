"""Find the first different JSON field in two normalized checkpoint streams."""

from itertools import zip_longest
import json

from .traces import LOCATION_FIELDS


MISSING = object()
FORCED_OPTIONS = ("WG_GOD", "WG_SKIPBATTLES")


def field_path(parent, key):
    if key.isidentifier():
        return f"{parent}.{key}" if parent else key
    return f"{parent}[{json.dumps(key, ensure_ascii=False)}]"


def difference(left, right, path=""):
    if isinstance(left, dict) and isinstance(right, dict):
        for key in sorted(left.keys() | right.keys()):
            mismatch = difference(left.get(key, MISSING), right.get(key, MISSING), field_path(path, key))
            if mismatch is not None:
                return mismatch
    elif isinstance(left, list) and isinstance(right, list):
        for index, (a, b) in enumerate(zip_longest(left, right, fillvalue=MISSING)):
            mismatch = difference(a, b, f"{path}[{index}]")
            if mismatch is not None:
                return mismatch
    elif left != right or isinstance(left, bool) != isinstance(right, bool):
        return path, left, right
    return None


def report(reason, mismatch, *, event=None, index=None, trace=None):
    field, expected, actual = mismatch
    return {
        "reason": reason,
        "trace": trace,
        "index": index,
        **{key: event.get(key) if event else None for key in LOCATION_FIELDS},
        "field": field,
        "expected": None if expected is MISSING else expected,
        "actual": None if actual is MISSING else actual,
        "expectedPresent": expected is not MISSING,
        "actualPresent": actual is not MISSING,
    }


def compare_traces(expected, actual, *, inventory_digest=None, source_revision=None, require_fixture=False):
    """Return the first difference, including a preflight failure, or None."""
    fingerprints = {"inventoryDigest": inventory_digest, "sourceRevision": source_revision}
    for label, document in (("expected", expected), ("actual", actual)):
        for field, current in fingerprints.items():
            value = document.get(field, MISSING)
            if current is not None and value != current:
                return report("stale_trace", (field, current, value), trace=label)
        options = document.get("options") or {}
        for field in FORCED_OPTIONS:
            if options.get(field):
                return report("forced_skip", (f"options.{field}", None, options[field]), trace=label)
        if document.get("forcedSkips"):
            reason = document["forcedSkips"][0]
            return report("forced_skip", ("forcedSkips[0]", None, reason), trace=label)
        if require_fixture:
            for field in (*fingerprints, "initialState", "inputs"):
                if document.get(field) is None:
                    return report("missing_fixture", (field, "recorded value", document.get(field, MISSING)), trace=label)

    for field in (*fingerprints, "route", "initialState", "inputs"):
        mismatch = difference(expected.get(field), actual.get(field), field)
        if mismatch is not None:
            return report("different_fixture", mismatch)

    pairs = zip_longest(expected["checkpoints"], actual["checkpoints"], fillvalue=MISSING)
    for index, (left, right) in enumerate(pairs):
        for label, event in (("expected", left), ("actual", right)):
            if event is not MISSING and event["kind"] == "forced_skip":
                return report("forced_skip", ("kind", "playable checkpoint", event),
                              trace=label, event=event, index=index)
        if left is MISSING or right is MISSING:
            return report("extra_checkpoint" if left is MISSING else "missing_checkpoint",
                          ("checkpoint", left, right), event=right if left is MISSING else left, index=index)
        for field in (*LOCATION_FIELDS, "kind", "data"):
            mismatch = difference(left[field], right[field], field)
            if mismatch is not None:
                return report("different_checkpoint", mismatch, event=left, index=index)
    return None
