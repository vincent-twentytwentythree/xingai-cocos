"""Audit the source EEX transition and resource sites against local reference evidence."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re

from inventory import EXPECTED, ROOT
from reference import ROUTES, validate_route


SCENARIO = re.compile(r"scripts/[RS]_\d{3}\.json")
ENTRY = re.compile(r"== scenario (\d+): ([RS]_\d{3})")
EXECUTION = re.compile(r"\[([RS]_\d{3}) (\d+)\.(\d+) #(\d+) d(\d+)\] (\w+) ")
BACKGROUND_INDEX = "gfx/backgrounds/index.json"
MAP_INDEX = "gfx/maps/index.json"
EFFECT_INDEX = "gfx/effects/index.json"


def checked_json(source, files, key):
    path = source / key
    data = path.read_bytes()
    identity = files.get(key)
    if identity != dict(bytes=len(data), sha256=sha256(data).hexdigest()):
        raise ValueError(f"Source no longer matches inventory at {key}")
    return json.loads(data)


def indexed(rows, key):
    values = {row[key]: row for row in rows}
    if len(values) != len(rows):
        raise ValueError(f"Duplicate metadata value for {key}")
    return values


def scenario_candidate(index, by_index):
    scenario_id = by_index.get(index)
    if scenario_id is None:
        return dict(index=index, outcome="missing-file ending")
    return dict(index=index, id=scenario_id)


def instruction_sites(script):
    """Walk flattened EEX bodies, preserving file positions and lexical IF/ELSE guards."""
    for scene in script["scenes"]:
        sections = scene["sections"]
        for section in sections:
            seen_conditions = [
                i for i, ins in enumerate(section["conditions"]) if ins["op"] not in (0, 2)
            ]
            for block in ("conditions", "body"):
                stack = []
                for pc, ins in enumerate(section[block]):
                    while stack and stack[-1][0] == pc:
                        stack.pop()
                    site = dict(scene=scene["index"], section=section["index"], block=block,
                                instruction=pc)
                    if block == "body":
                        if seen_conditions:
                            site["sectionChecks"] = seen_conditions
                        if len(sections) > 1:
                            site["sectionSelection"] = "last eligible section"
                    if stack:
                        site["guards"] = [guard for _, guard in stack]
                    yield site, ins
                    if "cond" not in ins:
                        continue
                    guard = dict(instruction=pc, opcode=ins["cond"]["op"])
                    yield {**site, "conditionOperand": True}, ins["cond"]
                    if block == "body":
                        end = ins["end"]
                        if not pc + 1 < end <= len(section[block]) or (stack and end > stack[-1][0]):
                            raise ValueError(f"Invalid IF span in {script['file']} at {site}")
                        stack.append((end, guard))


def transition(site, ins, script, by_index):
    op = ins["op"]
    args = ins["args"]
    body = site["block"] == "body" and not site.get("conditionOperand")
    if op == 0x11:
        entry = dict(kind="scenario-jump", status="dynamic", operands=args,
                     runtimeInputs=["EV[4051]"],
                     formula="(200 * EV[4051] + u16(operand) + 1) & 0xffff",
                     activation=("at block end, then at top-level file exit" if body
                                 else "counter write during condition evaluation"))
        if isinstance(args[0], int):
            entry["candidateIfEV4051IsZero"] = scenario_candidate(
                ((args[0] & 0xffff) + 1) & 0xffff, by_index)
        return entry
    if op == 0x76:
        if site["block"] == "conditions":
            return dict(kind="condition-list-goto", status="no VM jump", operands=args)
        target = ins.get("target")
        if target is None:
            return dict(kind="local-jump", status="unresolved", operands=args)
        sc, sec, pc = (target[k] for k in ("scene", "section", "index"))
        if not (0 <= sc < len(script["scenes"]) and
                0 <= sec < len(script["scenes"][sc]["sections"]) and
                0 <= pc < len(script["scenes"][sc]["sections"][sec]["body"])):
            raise ValueError(f"Invalid goto target in {script['file']} at {site}: {target}")
        instruction = script["scenes"][sc]["sections"][sec]["body"][pc]
        if "off" in instruction and instruction["off"] != target["off"]:
            raise ValueError(f"Goto offset mismatch in {script['file']} at {site}: {target}")
        return dict(kind="local-jump", status="decoded target", operands=args, target=target)
    if body and op in (0x0C, 0x0D, 0x03):
        kind = {0x0C: "exit-section", 0x0D: "next-scene", 0x03: "exit-block"}[op]
        return dict(kind=kind, activation="at block end" if op == 0x0D else "immediate")
    if body and op == 0 and not site.get("guards"):
        return dict(kind="section-body-end", runtimeInputs=["VM scene", "pending next_scene",
                    "pending goto_scenario", "VM block depth", "section count"])
    if op == 0x0E and script["kind"] == "battle":
        return dict(kind="battle-defeat", outcome="game over")
    if op == 0x0F:
        return dict(kind="ending", outcome="title", operands=args)
    if op == 0x6A:
        return dict(kind="exit-to-title")
    if op == 0x72 and ins["ext"]["sub"] == 22:
        return dict(kind="ending-routine", status="conditional", operands=ins["ext"]["nums"],
                    activation="returns to title only in mode 0")
    return None


def literal(args, index, mask=None, *, default=0):
    arg = args[index] if index < len(args) else default
    if not isinstance(arg, int):
        return None
    return arg if mask is None else arg & mask


def sound_effect_key(sound):
    if sound >= 300:
        return "audio/se/none.wav"
    pattern = ("se%02d", "se_m_%02d", "se_e_%02d")[sound // 100]
    return "audio/se/" + (pattern % (sound % 100)) + ".wav"


class ResourceIndex:
    def __init__(self, source, files):
        self.files = files
        backgrounds = checked_json(source, files, BACKGROUND_INDEX)
        self.backgrounds = indexed(backgrounds["images"], "entry")
        self.grids = indexed(backgrounds["buha"]["masks"], "entry")
        maps = checked_json(source, files, MAP_INDEX)
        self.maps = indexed(maps["maps"], "id")
        self.effects = checked_json(source, files, EFFECT_INDEX)

    def asset(self, kind, key):
        if key in self.files:
            return dict(kind=kind, status="resolved", key=key)
        jpg = key.removesuffix(".png") + ".jpg"
        if key.endswith(".png") and jpg in self.files:
            return dict(kind=kind, status="resolved", key=jpg, requestedKey=key)
        return dict(kind=kind, status="missing", requestedKey=key)

    @staticmethod
    def dynamic(kind, selector, key_pattern):
        return dict(kind=kind, status="dynamic", selector=selector, keyPattern=key_pattern)

    def scene(self, args, story):
        mode = literal(args, 0, 0xff if story else None)
        if mode is None:
            return [self.dynamic("scene-resource", "indirect scene mode", "gfx/{maps,backgrounds}/…")]
        if mode == 3:
            if story:
                return []  # StoryStage writes the map number and clears the background.
            base = literal(args, 4)
            if base == 0xffff:
                base = 99
            map_use = self.dynamic("battle-map", "base + 100 * low8(EV[4051])", "gfx/maps/<image>")
            if base is not None:
                map_use["base"] = base
                if base in self.maps:
                    map_use["candidateIfEV4051IsZero"] = self.asset(
                        "battle-map", "gfx/maps/" + self.maps[base]["image"])
            return [self.asset("battle-map-index", MAP_INDEX), map_use]
        if story and mode not in (0, 1, 2):
            return []
        a1, a2, a3 = (literal(args, i, 0xffff if story else None) for i in (1, 2, 3))
        base = 0
        if mode == 0:
            base = 0 if a1 == 0xffff else a1
        elif mode == 1:
            if a2 == 0 or (a1 == 0xffff and a3 == 0xffff):
                base = 114
            elif a2 is None or a1 is None or (a1 == 0xffff and a3 is None):
                base = None
            else:
                base = a3 + 40 if a1 == 0xffff else a1
        elif mode == 2:
            base = 0 if a3 == 0xffff else a3
        uses = [self.asset("background-index", BACKGROUND_INDEX)]
        ev = "EV[4027]" if story else "low8(EV[4027])"
        for kind, offset, entries in [("background", 40 if story and mode == 2 else 0, self.backgrounds),
                                      ("walking-grid", 0, self.grids)]:
            if kind == "walking-grid" and not story:
                continue
            use = self.dynamic(kind, f"low8(image) + {offset} + 256 * {ev}", "gfx/backgrounds/<file>")
            if base is not None:
                entry = (base & 0xff) + offset
                use["base"] = entry
                row = entries.get(entry) or (entries.get(0) if story else None)
                if row is not None:
                    use["candidateIfEV4027IsZero"] = self.asset(kind, "gfx/backgrounds/" + row["file"])
            uses.append(use)
        return uses

    def animation(self, kind, number):
        index = self.asset("effects-index", EFFECT_INDEX)
        if number is None:
            return [index, self.dynamic(kind, "indirect animation number",
                                        f"gfx/effects/{kind}/<entry>/<frame>.png")]
        animations = self.effects[kind]["anims"]
        animation = animations.get(f"{number:02d}", animations.get(str(number)))
        if animation is None:
            return [index, dict(kind=kind, status="missing", lookupKey=EFFECT_INDEX,
                                requestedEntry=number)]
        uses = [index, *(self.asset(kind, f"gfx/effects/{kind}/{number:02d}/img_{i:02d}.png")
                         for i in range(animation["images"]))]
        if kind != "dt" and animation["records"]:
            if animation["records"][0]["cue"] != 2 or any(r["cue"] == 3 for r in animation["records"]):
                uses.append(self.asset("animation-sound", sound_effect_key(animation["sound"] + 100)))
        return uses

    def map_patch(self, args):
        kind, revert, x = (literal(args, i, 0xff if i != 1 else None) for i in (0, 1, 3))
        if revert is not None and revert not in (0, 0xffff):
            return []
        if kind is None or x is None or revert is None:
            return [self.dynamic("terrain-patch", "terrain type, revert or x operand",
                                 "gfx/{effects/map_patches,ui}/<entry>")]
        if x >= 40:
            mine = literal(args, 5)
            if mine is None:
                return [self.dynamic("terrain-patch", "mine owner operand", "gfx/ui/u_select/16.png")]
            kind = 205 if mine == 1 else 201
        if 4 <= kind <= 200:
            return [self.asset("terrain-patch", f"gfx/effects/map_patches/{2 * kind - 8:03d}.png")]
        if kind == 3:
            return [self.asset("terrain-mark", "gfx/ui/mark/07.png")]
        if kind >= 204:
            return []
        key = "gfx/ui/u_select/19.png" if kind < 3 else "gfx/ui/u_select/16.png"
        uses = [self.asset("terrain-mark", key)]
        silent = literal(args, 6)
        if kind in (0, 2) and silent in (0, 0xffff):
            uses.append(self.asset("terrain-sound", "audio/se/se19.wav"))
        return uses

    def ending(self, mode, emblem):
        if mode == 1:
            return []
        if mode is None:
            return [self.dynamic("ending-presentation", "ending mode operand",
                                 "{video/end.ogv,gfx/screens/<entry>,audio/bgm/16.mp3}")]
        assets = ["data/texts.json", "audio/bgm/16.mp3", "gfx/screens/04.png", "gfx/screens/06.png"]
        if mode == 0:
            assets.append("video/end.ogv")
        if emblem is not None and 0 <= emblem < 2:
            assets.append(f"gfx/screens/{emblem + 1:02d}.png")
        uses = [self.asset("ending-presentation", key) for key in assets]
        if emblem is None:
            uses.append(self.dynamic("ending-emblem", "ending emblem operand", "gfx/screens/<entry>.png"))
        return uses

    def usages(self, ins, story):
        op, args = ins["op"], ins["args"]
        if op == 0x22:  # EEX name 'set_weather' actually plays video.
            value = literal(args, 0, 0xffff)
            if value is None:
                return [self.dynamic("video", "indirect video number", "video/<name>.ogv")]
            name = ["logo", "open", "end", "press"][value] if value < 4 else f"mov{value - 3:03d}"
            return [self.asset("video", f"video/{name}.ogv")]
        if op == 0x23:
            sound, mode = literal(args, 0, 0xffff), literal(args, 1)
            if mode == 0xff or (sound is not None and sound & 0xff == 0xff):
                return []
            if sound is None or mode is None:
                return [self.dynamic("sound-effect", "sound id or playback mode operand", "audio/se/<name>.wav")]
            return [self.asset("sound-effect", sound_effect_key(sound))]
        if op == 0x24:
            sound = literal(args, 0, 0xffff)
            if sound is None:
                return [self.dynamic("bgm", "indirect track operand + 2", "audio/bgm/<track>.mp3")]
            return [self.asset("bgm", f"audio/bgm/{sound + 2:02d}.mp3")] if sound + 2 < 0xff else []
        if op == 0x27:
            return self.scene(args, story)
        if op == 0x0F:
            return self.ending(0, literal(args, 0, 0xffff))
        if op == 0x0E and not story:
            return [self.asset("game-over", key) for key in ("gfx/screens/07.png", "audio/se/se40.wav")]
        if op == 0x30 and story:
            return [self.dynamic("story-sprite", "live R sprite table and person operand",
                                 "gfx/rpg_sprites/<entry>.png")]
        if op in (0x35, 0x75):
            index = literal(args, 1, 0xffff)
            if index is None:
                return [self.dynamic("sprite-override", "indirect sprite operand", "gfx/<sprite-sheet>.png")]
            if op == 0x35:
                return [self.asset("sprite-override", f"gfx/rpg_sprites/{index:03d}.png")]
            if index <= 32:
                return [self.dynamic("sprite-override", "battle class and sprite override operand",
                                     "gfx/units/{mov,atk,spc}/<entry>.png")]
            return [self.asset("sprite-override", f"gfx/units/{sheet}/{index + 0x12f:03d}.png")
                    for sheet in ("mov", "atk", "spc")]
        if op in (0x14, 0x15, 0x29, 0x7A) and (op != 0x29 or story):
            return [self.dynamic("portrait", "speaker/person selector and live face table",
                                 "gfx/portraits/{large,fb}/<entry>.png")]
        if op in (0x46, 0x47) and not story:
            return [self.dynamic("battle-sprite", "deployment and live class/person sprite tables",
                                 "gfx/units/{mov,atk,spc}/<entry>.png")]
        if op == 0x21 and not story:
            mode = literal(args, 2)
            if mode is None:
                return [self.dynamic("terrain-mark", "placement or revert mode",
                                     "{gfx/ui/u_select/19.png,audio/se/se18.wav}")]
            key = "audio/se/se18.wav" if mode == 1 else "gfx/ui/u_select/19.png"
            return [self.asset("terrain-mark", key)]
        if op == 0x58 and not story:
            return self.map_patch(args)
        if op == 0x6B and not story:
            number = literal(args, 2)
            if number is None:
                return [self.asset("effects-index", EFFECT_INDEX),
                        self.dynamic("cell-effect", "indirect effect operand",
                                     "gfx/effects/{xben,mcall}/<entry>/<frame>.png")]
            return self.animation("xben", number) if number < 100 else self.animation("mcall", number % 100)
        if op == 0x68:
            first, second, backdrop = (literal(args, i, 0xffff) for i in range(3))
            if (first is not None and first >= 0x400 or second is not None and second >= 0x400
                    or first is not None and first == second):
                return []
            use = self.dynamic("duel-presentation", "EV[4087], combatants and duel mode",
                               "gfx/{screens,units,portraits}/<entry>")
            if backdrop is not None:
                use["classicBackdropCandidate"] = self.asset("duel-backdrop", f"gfx/screens/{backdrop:02d}.png")
            return [use]
        if op not in (0x72, 0x7B):
            return []
        sub, nums = ins["ext"]["sub"], ins["ext"].get("nums") or []
        if op == 0x72 and sub == 22:
            return self.ending(literal(nums, 1), literal(nums, 0))
        if op == 0x72 and sub == 24:
            mode, voice = literal(nums, 0, 0xff), literal(nums, 2, 0xff)
            if mode == 0:
                return []
            if mode is None or voice is None:
                return [self.dynamic("click-voice", "indirect assignment mode or voice", "audio/se/se_v_<entry>.wav")]
            return [self.asset("click-voice", f"audio/se/se_v_{voice:03d}.wav")]
        if op == 0x72 and sub == 12 and not story and len(nums) >= 10:
            slot, number = literal(nums, 0), literal(nums, 9, 0xffff)
            if number == 0 or slot is not None and not 0 <= slot < 40:
                return []
            return self.animation("dt", number - 1 if number is not None else None)
        if op == 0x72 and sub in (1, 2, 3) and not story:
            number = literal(nums, 1)
            if number is not None and not 0 <= number < 100:
                return []
            return self.animation("xben", number)
        return []


def observations(reference, by_index):
    edges = defaultdict(list)
    routes = {}
    capture_path = reference / "capture.json"
    metadata = json.loads(capture_path.read_bytes())
    for route, (_, destination) in ROUTES.items():
        path = reference / f"{route}.json"
        data = path.read_bytes()
        events = json.loads(data)
        validate_route(events, destination)
        entries, choices = [], []
        last_instruction = last_jump = None
        for event_index, line in enumerate(events):
            entry = ENTRY.fullmatch(line)
            if entry:
                number, scenario_id = entry.groups()
                if by_index.get(int(number)) != scenario_id:
                    raise ValueError(f"Trace identity mismatch at {path.name}:{event_index}")
                if entries:
                    previous = entries[-1]
                    edges[previous["id"], scenario_id].append(
                        dict(fixture=path.name, fromEvent=previous["event"], toEvent=event_index,
                             lastExecutedScenarioJump=last_jump))
                entries.append(dict(id=scenario_id, event=event_index))
                last_instruction = last_jump = None
            elif execution := EXECUTION.match(line):
                scenario_id, scene, section, pc, depth, name = execution.groups()
                if not entries or entries[-1]["id"] != scenario_id:
                    raise ValueError(f"Instruction outside its scenario at {path.name}:{event_index}")
                last_instruction = dict(scene=int(scene), section=int(section), instruction=int(pc),
                                        depth=int(depth), event=event_index)
                if name == "goto_scenario":
                    last_jump = last_instruction
            elif line.lstrip().startswith("[menu]"):
                payload = line.lstrip()[len("[menu]"):].lstrip()
                options, consumed = json.JSONDecoder().raw_decode(payload)
                suffix = payload[consumed:]
                if not isinstance(options, list) or not suffix.startswith(" -> ") or not entries:
                    raise ValueError(f"Invalid menu evidence at {path.name}:{event_index}")
                selected = suffix.removeprefix(" -> ")
                if selected in options:
                    selection = options.index(selected) + 1
                elif match := re.fullmatch(r"(\d+) \(avoiding .+\)", selected):
                    selection = int(match[1])
                    if not 1 <= selection <= len(options):
                        raise ValueError(f"Menu selection out of bounds at {path.name}:{event_index}")
                else:
                    selection = None
                choices.append(dict(scenario=entries[-1]["id"], event=event_index,
                                    precedingInstruction=last_instruction, options=options,
                                    selectedText=selected, selectedOption=selection))
        routes[route] = dict(fixture=path.name, sha256=sha256(data).hexdigest(), mode="direct-entry autoplay",
                             entries=entries, choices=choices)
    observed = [dict(source=source, target=target, observations=items)
                for (source, target), items in sorted(edges.items())]
    return dict(captureFile=capture_path.name, revision=metadata["revision"], godot=metadata["godot"],
                routes=routes), observed


def analyze(source, manifest, reference):
    files = manifest["files"]
    rows = manifest["scenarios"]
    digest = sha256(json.dumps(files, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    if manifest["digest"] != digest:
        raise ValueError("Asset inventory digest mismatch")
    for name in ("id", "index", "key"):
        indexed(rows, name)
    counts = Counter(row["kind"] for row in rows)
    actual = {path.relative_to(source).as_posix() for path in (source / "scripts").glob("[RS]_*.json")}
    expected = {row["key"] for row in rows}
    if (counts != EXPECTED or actual != expected or
            expected != {key for key in files if SCENARIO.fullmatch(key)}):
        raise ValueError(f"Scenario set mismatch: {counts}. Missing: {sorted(expected - actual)}. "
                         f"Unindexed: {sorted(actual - expected)}.")
    by_index = {row["index"]: row["id"] for row in rows}
    evidence, edges = observations(reference, by_index)
    outgoing = defaultdict(list)
    incoming = defaultdict(list)
    for edge in edges:
        outgoing[edge["source"]].append(edge["target"])
        incoming[edge["target"]].append(edge["source"])
    resources = ResourceIndex(source, files)
    results = []
    for row in sorted(rows, key=lambda row: row["index"]):
        script = checked_json(source, files, row["key"])
        if (script["file"], script["scenario_index"], script["kind"]) != (
                row["id"] + ".eex", row["index"], row["kind"]):
            raise ValueError(f"Scenario identity mismatch at {row['key']}")
        transitions, usages, choice_sites = [], [], []
        for site, ins in instruction_sites(script):
            at = {**site, "opcode": ins["op"], "name": ins["name"]}
            if "off" in ins:
                at["offset"] = ins["off"]
            if "ext" in ins:
                at["subcommand"] = ins["ext"]["sub"]
            if result := transition(site, ins, script, by_index):
                transitions.append({**at, **result})
            if uses := resources.usages(ins, row["kind"] == "story"):
                usages.append({**at, "resources": uses})
            if ins["op"] == 0x12 or (ins["op"] in (0x72, 0x7B) and at["subcommand"] == 34):
                choice_sites.append(at)
        scenario_id = row["id"]
        results.append(dict(id=scenario_id, index=row["index"], kind=row["kind"], key=row["key"],
                            transitionSites=transitions, choiceSites=choice_sites, resourceSites=usages,
                            observedFrom=incoming[scenario_id], observedTo=outgoing[scenario_id],
                            entryState="not captured in these fixtures",
                            implicitFileExit=dict(
                                candidateIfCounterUnchanged=scenario_candidate(
                                    (row["index"] + 1) & 0xffff, by_index))))
    totals = dict(
        scenarioKinds=dict(counts), observedEdges=len(edges),
        transitions=dict(Counter(site["kind"] for row in results for site in row["transitionSites"])),
        choiceSites=sum(len(row["choiceSites"]) for row in results),
        resourceSites=sum(len(row["resourceSites"]) for row in results),
        resources=dict(Counter(resource["status"] for row in results for site in row["resourceSites"]
                               for resource in site["resources"])))
    scope = dict(
        positions="Zero-based scene, section, instruction and fixture event numbers.",
        staticGraph=("Potential transition sites. Guards are lexical IF/ELSE context. Section selection, "
                     "writes, VM depth and cross-section jumps can alter execution. Static candidates carry no "
                     "reachability claim."),
        runtimeEdges=("Only successive scenario entry lines from the named fixtures establish observed edges. "
                      "The recorded last executed jump is evidence about preceding execution."),
        resources=("Recognized resource-bearing instructions in script bodies and conditions. Resolved means "
                   "the named logical key exists in the supplied inventory, with Godot's PNG-to-JPG fallback. "
                   "Dynamic selectors and conditional base candidates require live state. Shared stage/UI/"
                   "combat dependencies and arbitrary resource effects of memory writes are outside this audit."))
    return dict(version=1, inventoryDigest=digest, reference=evidence, scope=scope, totals=totals,
                observedEdges=edges, scenarios=results)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT.parent / "xingai-godot/game/assets")
    parser.add_argument("--inventory", type=Path, default=ROOT / ".xingai/inventory.json")
    parser.add_argument("--reference", type=Path, default=ROOT / ".xingai/reference")
    parser.add_argument("--output", type=Path, default=ROOT / ".xingai/analysis.json")
    args = parser.parse_args()
    manifest = json.loads(args.inventory.read_bytes())
    report = analyze(args.source.resolve(strict=True), manifest, args.reference)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n",
                           encoding="utf-8")
    print(f"Analyzed {len(report['scenarios'])} scenarios, {report['totals']['observedEdges']} observed edges "
          f"and {report['totals']['resourceSites']} resource sites.")


if __name__ == "__main__":
    main()
