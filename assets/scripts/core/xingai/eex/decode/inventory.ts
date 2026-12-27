import type { EexDocument, EexInstruction, EexKind } from './decode';
import { EXT_COMMANDS, EXT_TESTS, SPECIAL_FUNCTION_COUNT } from './extension';
import { EEX_OPCODES } from './opcodes';

type EexContext = 'section-condition' | 'if-condition' | 'body' | 'nested-body';

interface Site {
  readonly id: string;
  readonly scene: number;
  readonly section: number;
  readonly index: number;
  readonly off: number;
  readonly context: EexContext;
  readonly depth: number;
}

interface Usage {
  instructions: number;
  readonly contexts: Partial<Record<`${EexKind}:${EexContext}`, number>>;
  first: Site | null;
}

function usage(): Usage {
  return { instructions: 0, contexts: {}, first: null };
}

/** Accumulate decoded source sites for implementation and coverage tracking. */
export class EexHandlerInventory {
  readonly #opcodes = EEX_OPCODES.map(({ name }, op) => ({
    op,
    name,
    ...usage(),
  }));
  readonly #extensions = [
    ...EXT_COMMANDS.map(({ name }, sub) => ({
      op: 0x72,
      sub,
      name,
      ...usage(),
    })),
    ...EXT_TESTS.map(({ name }, sub) => ({ op: 0x7b, sub, name, ...usage() })),
  ];
  readonly #specialFunctions = Array.from(
    { length: SPECIAL_FUNCTION_COUNT },
    (_, sub) => ({
      op: 0x71,
      sub,
      ...usage(),
    }),
  );
  readonly #scenarios = new Map<
    string,
    {
      index: number;
      kind: EexKind;
      scenes: number;
      sections: number;
      instructions: number;
    }
  >();

  add(document: EexDocument): void {
    if (this.#scenarios.has(document.id))
      throw new Error(`Duplicate EEX document ${document.id}`);
    let sections = 0;
    let instructions = 0;
    const count = (instruction: EexInstruction, site: Site) => {
      const context = `${document.kind}:${site.context}` as const;
      const update = (row: Usage) => {
        row.instructions++;
        row.contexts[context] = (row.contexts[context] ?? 0) + 1;
        if (row.first === null || row.first.id > site.id) row.first = site;
      };
      instructions++;
      update(this.#opcodes[instruction.op]);
      if (instruction.ext) {
        const variant =
          (instruction.op === 0x7b ? EXT_COMMANDS.length : 0) +
          instruction.ext.sub;
        update(this.#extensions[variant]);
      } else if (instruction.op === 0x71) {
        update(this.#specialFunctions[instruction.args[0] as number]);
      }
    };
    for (const scene of document.scenes) {
      for (const section of scene.sections) {
        sections++;
        const location = {
          id: document.id,
          scene: scene.index,
          section: section.index,
        };
        section.conditions.forEach((instruction, index) =>
          count(instruction, {
            ...location,
            index,
            off: instruction.off,
            context: 'section-condition',
            depth: 0,
          }),
        );
        const ends: number[] = [];
        section.body.forEach((instruction, index) => {
          while (ends[ends.length - 1] === index) ends.pop();
          const depth = ends.length;
          const site = { ...location, index, off: instruction.off, depth };
          count(instruction, {
            ...site,
            context: depth === 0 ? 'body' : 'nested-body',
          });
          if (instruction.cond) {
            count(instruction.cond, {
              ...site,
              off: instruction.cond.off,
              context: 'if-condition',
            });
            ends.push(instruction.end!);
          }
        });
      }
    }
    this.#scenarios.set(document.id, {
      index: document.scenario_index,
      kind: document.kind,
      scenes: document.scenes.length,
      sections,
      instructions,
    });
  }

  report() {
    return {
      scenarios: Array.from(this.#scenarios.entries())
        .sort(([, a], [, b]) => a.index - b.index)
        .map(([id, summary]) => ({ id, ...summary })),
      opcodes: this.#opcodes.map((row) => ({
        ...row,
        contexts: { ...row.contexts },
      })),
      extensions: this.#extensions.map((row) => ({
        ...row,
        contexts: { ...row.contexts },
      })),
      specialFunctions: this.#specialFunctions.map((row) => ({
        ...row,
        contexts: { ...row.contexts },
      })),
    };
  }
}
