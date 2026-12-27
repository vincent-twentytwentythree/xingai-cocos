"""Scenario replay budgets. Sampling applies to observations, never player decisions."""

STRIDES = {"full": 1, "half": 2, "quarter": 4, "eighth": 8}


def add_sampling(parser):
    group = parser.add_mutually_exclusive_group()
    for mode in STRIDES:
        if mode == "full":
            continue
        group.add_argument("--" + mode, dest="mode", action="store_const", const=mode,
                           help=f"Sample optional checks and isolate results in {mode}-evidence.")
    parser.set_defaults(mode="full")


def message_hold(native_ms, mode):
    if mode == "full" or not native_ms:
        return native_ms
    return min(native_ms, 600 // STRIDES[mode])
