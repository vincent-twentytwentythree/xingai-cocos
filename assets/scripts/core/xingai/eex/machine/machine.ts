import type { EexDocument, EexInstruction, EexTarget } from '../decode/decode';
import type {
  EexHandlerResult,
  EexHost,
  EexInvocation,
  EexPending,
  EexProtocol,
  EexReply,
  EexSite,
} from './host';

interface Selection {
  readonly kind: 'select';
  readonly section: number;
  readonly pc: number;
  readonly selected: number | null;
}

interface Level {
  readonly last: boolean;
  readonly nextScene: boolean;
  readonly endFile: boolean;
}

interface Body {
  readonly kind: 'body';
  readonly scene: number;
  readonly section: number;
  readonly pc: number;
  readonly checkingIf: boolean;
  readonly blockEnd: number;
  readonly levels: readonly Level[];
}

type Finish = 'scenes-exhausted' | 'scenario-end' | 'cancelled';

type Terminal<P extends EexProtocol> =
  | { readonly kind: 'finish'; readonly reason: Finish }
  | { readonly kind: 'transition'; readonly transition: P['transition'] }
  | { readonly kind: 'fault'; readonly fault: EexFault };

export interface EexCursor<P extends EexProtocol> {
  readonly id: string;
  readonly generation: number;
  readonly scene: number;
  readonly phase: Selection | Body | Terminal<P>;
  readonly lastIf: number;
  readonly nextWaitId: number;
  readonly pending?: EexPending<P>;
  readonly workSinceBoundary: number;
  readonly backJumpsSinceProgress: number;
  readonly impure?: boolean;
}

export interface EexFault {
  readonly code:
    | 'invalid-cursor'
    | 'invalid-budget'
    | 'stale-reply'
    | 'invalid-reply'
    | 'missing-handler'
    | 'handler-fault'
    | 'invalid-flow'
    | 'non-progress'
    | 'work-limit';
  readonly reason: string;
  readonly recoverable: boolean;
  readonly file: string;
  readonly site?: EexSite;
}

type Edge =
  | {
      readonly kind: 'yield';
      readonly reason: 'budget' | 'idle';
    }
  | {
      readonly kind: 'yield';
      readonly reason: 'poll-complete';
      readonly pure: boolean;
    }
  | {
      readonly kind: 'yield';
      readonly reason: 'scene-advanced';
      readonly previousScene: number;
      readonly ranBody: boolean;
    };

export type EexStep<P extends EexProtocol> = (
  | Edge
  | Terminal<P>
  | { readonly kind: 'wait'; readonly pending: EexPending<P> }
) & {
  readonly cursor: EexCursor<P>;
  readonly effects: readonly P['effect'][];
};

export interface EexAdvance<P extends EexProtocol> {
  readonly generation: number;
  readonly budget?: number;
  readonly reply?: EexReply<P>;
}

export interface EexLimits {
  readonly maxWorkPerPoll: number;
  readonly maxBackJumpsWithoutProgress: number;
}

const DEFAULT_LIMITS: EexLimits = {
  maxWorkPerPoll: 100_000,
  maxBackJumpsWithoutProgress: 4_096,
};
const DEFAULT_BUDGET = 256;
// Reference EexVM.PURE_OPS and PURE_EXT, used by the battle event loop.
const PURE_OPERATIONS = new Set([
  'end',
  'if',
  'comment',
  'else',
  'goto',
  'int_var_op',
  'set_flag',
  'data_transfer',
  'set_attr',
  'copy_person_word',
  'set_equipment',
  'level_up',
  'op_52',
  'unit_op_4e',
  'op_1b',
  'op_51',
]);
const PURE_EXTENSIONS = new Set([4, 5, 6, 7, 9, 10, 21, 23, 24, 26, 35, 36]);

function isPure(instruction: EexInstruction): boolean {
  return (
    instruction.name.startsWith('test_') ||
    PURE_OPERATIONS.has(instruction.name) ||
    (instruction.op === 0x72 && PURE_EXTENSIONS.has(instruction.ext?.sub ?? -1))
  );
}
const initialLevel: Level = { last: true, nextScene: false, endFile: false };
const select = (): Selection => ({
  kind: 'select',
  section: 0,
  pc: 0,
  selected: null,
});
type Send<P extends EexProtocol> = (
  result: Edge | Terminal<P> | { kind: 'wait'; pending: EexPending<P> },
) => EexStep<P>;

function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function inRange(value: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value < max;
}

/** Reissue a validated wait under the new session generation. */
export function rebaseEexCursor<P extends EexProtocol>(
  cursor: EexCursor<P>,
  generation: number,
): EexCursor<P> {
  const { pending } = cursor;
  return {
    ...cursor,
    generation,
    pending: pending && {
      ...pending,
      token: { ...pending.token, generation },
    },
  };
}

function newPoll<P extends EexProtocol>(cursor: EexCursor<P>): EexCursor<P> {
  return {
    ...cursor,
    phase: select(),
    workSinceBoundary: 0,
    backJumpsSinceProgress: 0,
    impure: false,
  };
}

function updateLevel(body: Body, patch: Partial<Level>): Body {
  const levels = body.levels.slice();
  const top = levels.length - 1;
  levels[top] = { ...levels[top], ...patch };
  return { ...body, levels };
}

/** Owns the script and host dispatch. The caller retains only the latest returned cursor. */
export class EexMachine<State, P extends EexProtocol = EexProtocol> {
  constructor(
    readonly document: EexDocument,
    readonly host: EexHost<State, P>,
    readonly limits: EexLimits = DEFAULT_LIMITS,
  ) {
    if (
      !positiveInteger(limits.maxWorkPerPoll) ||
      !positiveInteger(limits.maxBackJumpsWithoutProgress)
    ) {
      throw new RangeError('EEX machine limits must be positive safe integers');
    }
  }

  start(generation: number, scene = 0): EexCursor<P> {
    if (
      !Number.isSafeInteger(generation) ||
      generation < 0 ||
      !Number.isInteger(scene) ||
      scene < 0 ||
      scene >= this.document.scenes.length
    ) {
      throw new RangeError('Invalid EEX starting generation or scene');
    }
    return {
      id: this.document.id,
      generation,
      scene,
      phase: select(),
      lastIf: -1,
      nextWaitId: 1,
      workSinceBoundary: 0,
      backJumpsSinceProgress: 0,
    };
  }

  /** Validate a steady poll or a suspended instruction without advancing it. */
  checkpointCursor(
    saved: unknown,
    verifyWait: (invocation: EexInvocation, pending: EexPending<P>) => boolean,
  ): EexCursor<P> {
    const invalid = () =>
      new Error(`${this.document.file}: invalid checkpoint cursor`);
    const cursor = saved as EexCursor<P>;
    const { scenes } = this.document;
    if (
      cursor?.id !== this.document.id ||
      !inRange(cursor.generation, Number.MAX_SAFE_INTEGER - 1) ||
      !inRange(cursor.scene, scenes.length) ||
      !positiveInteger(cursor.nextWaitId) ||
      cursor.nextWaitId >= Number.MAX_SAFE_INTEGER ||
      cursor.workSinceBoundary !== 0 ||
      cursor.backJumpsSinceProgress !== 0 ||
      (cursor.impure !== undefined && typeof cursor.impure !== 'boolean')
    )
      throw invalid();
    const { phase, pending } = cursor;
    const sections = scenes[cursor.scene].sections;
    const documentSections = scenes.flatMap((scene) => scene.sections);
    if (
      cursor.lastIf !== -1 &&
      !documentSections.some((section) =>
        section.body.some(
          (instruction) =>
            instruction.op === 1 && instruction.off === cursor.lastIf,
        ),
      )
    )
      throw invalid();
    if (phase?.kind === 'select') {
      if (
        !inRange(phase.section, sections.length + Number(!pending)) ||
        !inRange(
          phase.pc,
          pending ? sections[phase.section].conditions.length : 1,
        ) ||
        (phase.selected !== null && !inRange(phase.selected, phase.section)) ||
        (pending === undefined &&
          (phase.section !== 0 || phase.selected !== null || cursor.impure))
      )
        throw invalid();
    } else if (phase?.kind === 'body' && pending) {
      const section = scenes[phase.scene]?.sections[phase.section];
      if (
        !Number.isInteger(phase.scene) ||
        !Number.isInteger(phase.section) ||
        !section ||
        !inRange(phase.pc, section.body.length) ||
        typeof phase.checkingIf !== 'boolean' ||
        (phase.checkingIf && section.body[phase.pc].off !== cursor.lastIf) ||
        !Number.isInteger(phase.blockEnd) ||
        !documentSections.some(
          (section) =>
            section.body_end === phase.blockEnd ||
            section.body.some(
              (instruction) => instruction.end_off === phase.blockEnd,
            ),
        ) ||
        !Array.isArray(phase.levels) ||
        phase.levels.length === 0 ||
        phase.levels.some(
          (level) =>
            typeof level?.last !== 'boolean' ||
            typeof level.nextScene !== 'boolean' ||
            typeof level.endFile !== 'boolean',
        )
      )
        throw invalid();
    } else throw invalid();
    if (pending !== undefined) {
      const invocation = this.invocation(cursor);
      if (
        pending?.token?.generation !== cursor.generation ||
        pending.token.waitId !== cursor.nextWaitId - 1 ||
        pending.token.waitId < 1 ||
        !invocation ||
        !this.host.handler(invocation.instruction)?.resume ||
        !verifyWait(invocation, pending)
      )
        throw new Error(
          `${this.document.file}: invalid checkpoint continuation`,
        );
    }
    return cursor;
  }

  cancel(cursor: EexCursor<P>): EexCursor<P> {
    return {
      ...cursor,
      phase: { kind: 'finish', reason: 'cancelled' },
      pending: undefined,
    };
  }

  advance(
    state: State,
    current: EexCursor<P>,
    options: EexAdvance<P>,
  ): EexStep<P> {
    let cursor = current;
    let reply = options.reply;
    let budget = options.budget ?? DEFAULT_BUDGET;
    const effects: P['effect'][] = [];
    const send: Send<P> = (result) => ({ ...result, cursor, effects });
    const terminal = (phase: Terminal<P>) => {
      if (phase.kind === 'finish' || phase.kind === 'transition')
        this.host.endScenario?.(state);
      cursor = { ...cursor, phase, pending: undefined };
      return send(phase);
    };
    const fault = (
      code: EexFault['code'],
      reason: string,
      recoverable: boolean,
      site?: EexSite,
    ) => {
      const phase = {
        kind: 'fault',
        fault: { code, reason, recoverable, file: this.document.file, site },
      } as const;
      return recoverable ? send(phase) : terminal(phase);
    };
    const completePoll = (): EexStep<P> => {
      const pure = !cursor.impure;
      cursor = newPoll(cursor);
      return send({ kind: 'yield', reason: 'poll-complete', pure });
    };
    const advanceScene = (ranBody: boolean): EexStep<P> => {
      const previousScene = cursor.scene;
      cursor = { ...newPoll(cursor), scene: previousScene + 1 };
      return cursor.scene >= this.document.scenes.length
        ? terminal({ kind: 'finish', reason: 'scenes-exhausted' })
        : send({
            kind: 'yield',
            reason: 'scene-advanced',
            previousScene,
            ranBody,
          });
    };
    if (cursor.id !== this.document.id) {
      return fault(
        'invalid-cursor',
        'Cursor belongs to a different scenario',
        false,
      );
    }
    if (cursor.generation !== options.generation) {
      cursor = this.cancel(cursor);
      return send({ kind: 'finish', reason: 'cancelled' });
    }
    if (!positiveInteger(budget))
      return fault(
        'invalid-budget',
        'Budget must be a positive safe integer',
        true,
      );
    if (
      reply &&
      (!cursor.pending ||
        reply.generation !== cursor.generation ||
        reply.waitId !== cursor.pending.token.waitId ||
        reply.kind !== cursor.pending.request.kind)
    ) {
      return fault(
        'stale-reply',
        'Reply does not match the active wait',
        true,
        this.invocation(cursor)?.site,
      );
    }
    if (cursor.pending && !reply)
      return send({ kind: 'wait', pending: cursor.pending });

    while (budget > 0) {
      const phase = cursor.phase;
      if (phase.kind !== 'select' && phase.kind !== 'body') return send(phase);
      const scene = this.document.scenes[cursor.scene];
      if (!scene)
        return fault(
          'invalid-cursor',
          'Active scene is outside the script',
          false,
        );
      if (phase.kind === 'select') {
        if (scene.sections.length === 0) return advanceScene(false);
        if (phase.section === scene.sections.length) {
          if (phase.selected === null) {
            cursor = newPoll(cursor);
            return send({ kind: 'yield', reason: 'idle' });
          }
          cursor = {
            ...cursor,
            phase: {
              kind: 'body',
              scene: cursor.scene,
              section: phase.selected,
              pc: 0,
              checkingIf: false,
              blockEnd: scene.sections[phase.selected].body_end,
              levels: [initialLevel],
            },
          };
          continue;
        }
      } else {
        const section =
          this.document.scenes[phase.scene]?.sections[phase.section];
        // Some source loops leave an extra dynamic level when they reach the body's final END.
        if (section && phase.pc === section.body.length && !phase.checkingIf) {
          return completePoll();
        }
      }

      const invocation = this.invocation(cursor);
      if (!invocation)
        return fault(
          'invalid-cursor',
          'Cursor is outside the instruction list',
          false,
        );
      const { instruction, site } = invocation;
      if (cursor.workSinceBoundary >= this.limits.maxWorkPerPoll) {
        return fault(
          'work-limit',
          'Instruction limit reached within one poll or wait interval',
          false,
          site,
        );
      }
      budget--;

      if (phase.kind === 'body' && site.block === 'body') {
        if (instruction.op === 0) {
          const top = phase.levels[phase.levels.length - 1];
          if (
            top.nextScene ||
            (site.depth === 0 && scene.sections.length === 1)
          )
            return advanceScene(true);
          if (top.endFile)
            return terminal({ kind: 'finish', reason: 'scenario-end' });
          if (site.depth === 0) {
            return completePoll();
          }
          cursor = {
            ...cursor,
            workSinceBoundary: cursor.workSinceBoundary + 1,
            phase: {
              ...phase,
              pc: phase.pc + 1,
              levels: phase.levels.slice(0, -1),
            },
          };
          continue;
        }
        if (instruction.op === 1) {
          cursor = {
            ...cursor,
            lastIf: instruction.off,
            workSinceBoundary: cursor.workSinceBoundary + 1,
            phase: { ...phase, checkingIf: true },
          };
          continue;
        }
        if (instruction.op === 3 || instruction.op === 0x0c) {
          return completePoll();
        }
      } else if (phase.kind === 'select' && instruction.op === 0) {
        cursor = {
          ...cursor,
          phase: {
            kind: 'select',
            section: phase.section + 1,
            pc: 0,
            selected: phase.section,
          },
          workSinceBoundary: cursor.workSinceBoundary + 1,
        };
        continue;
      }

      if (phase.kind === 'body' && instruction.op === 0x76) {
        const target = instruction.target;
        if (!target || !this.destination(target)) {
          return fault(
            'invalid-flow',
            'Goto target is outside the decoded body instructions',
            false,
            site,
          );
        }
        const backJumpsSinceProgress =
          cursor.backJumpsSinceProgress + Number(target.off <= instruction.off);
        if (backJumpsSinceProgress >= this.limits.maxBackJumpsWithoutProgress) {
          return fault(
            'non-progress',
            'Repeated backward jumps without a state change or wait',
            false,
            site,
          );
        }
        const leaves =
          target.off <= cursor.lastIf ||
          (target.off >= phase.blockEnd &&
            instruction.off + 2 < phase.blockEnd);
        cursor = {
          ...cursor,
          backJumpsSinceProgress,
          workSinceBoundary: cursor.workSinceBoundary + 1,
          phase: {
            ...phase,
            scene: target.scene,
            section: target.section,
            pc: target.index,
            checkingIf: false,
            levels:
              leaves && site.depth > 0
                ? phase.levels.slice(0, -1)
                : phase.levels,
          },
        };
        continue;
      }

      let result:
        | EexHandlerResult<P>
        | { readonly kind: 'reject'; readonly reason: string };
      // Comments and condition-list gotos return success in the reference polling path.
      if (
        instruction.op === 2 ||
        (phase.kind === 'select' &&
          (instruction.op === 3 || instruction.op === 0x76)) ||
        instruction.op === 0x0c
      ) {
        result = { kind: 'complete', test: true };
      } else if (site.block === 'if-condition' && instruction.op === 3) {
        result = { kind: 'complete' };
      } else {
        try {
          const handler = this.host.handler(instruction);
          if (!handler)
            return fault(
              'missing-handler',
              'No handler for this instruction',
              false,
              site,
            );
          if (reply && cursor.pending) {
            if (!handler.resume)
              return fault(
                'missing-handler',
                'Wait has no resume handler',
                false,
                site,
              );
            result = handler.resume(state, invocation, cursor.pending, reply);
          } else {
            result = handler.execute(state, invocation);
          }
          if (result.kind === 'wait' && !handler.resume) {
            return fault(
              'missing-handler',
              'Wait has no resume handler',
              false,
              site,
            );
          }
        } catch (error) {
          return fault(
            'handler-fault',
            error instanceof Error ? error.message : String(error),
            false,
            site,
          );
        }
      }
      if (result.kind === 'reject')
        return fault('invalid-reply', result.reason, true, site);
      if (result.kind === 'fault')
        return fault('handler-fault', result.reason, false, site);
      for (const effect of result.effects ?? []) effects.push(effect);
      if (!cursor.impure && !isPure(instruction))
        cursor = { ...cursor, impure: true };
      const resumed = Boolean(reply);
      reply = undefined;
      cursor = {
        ...cursor,
        pending: undefined,
        workSinceBoundary: cursor.workSinceBoundary + 1,
      };
      if (result.kind === 'transition')
        return terminal({ kind: 'transition', transition: result.transition });
      if (result.kind === 'wait') {
        const pending = {
          token: { generation: cursor.generation, waitId: cursor.nextWaitId },
          request: result.request,
          continuation: result.continuation,
        };
        cursor = {
          ...cursor,
          pending,
          nextWaitId: cursor.nextWaitId + 1,
          workSinceBoundary: 0,
          backJumpsSinceProgress: 0,
        };
        return send({ kind: 'wait', pending });
      }
      if (result.changed || resumed)
        cursor = { ...cursor, backJumpsSinceProgress: 0 };
      if (phase.kind === 'select') {
        cursor = {
          ...cursor,
          phase:
            result.test === false
              ? { ...phase, section: phase.section + 1, pc: 0 }
              : { ...phase, pc: phase.pc + 1 },
        };
      } else if (phase.checkingIf) {
        const branch =
          this.document.scenes[phase.scene].sections[phase.section].body[
            phase.pc
          ];
        if (branch.end === undefined || branch.end_off === undefined) {
          return fault(
            'invalid-flow',
            'IF is missing its child block boundary',
            false,
            site,
          );
        }
        const isElse = instruction.op === 3;
        const take = isElse
          ? !phase.levels[phase.levels.length - 1].last
          : result.test !== false;
        const body = isElse ? phase : updateLevel(phase, { last: take });
        cursor = {
          ...cursor,
          phase: {
            ...body,
            checkingIf: false,
            blockEnd: branch.end_off,
            pc: take ? phase.pc + 1 : branch.end,
            levels: take ? [...body.levels, initialLevel] : body.levels,
          },
        };
      } else {
        let next = { ...phase, pc: phase.pc + 1 };
        if (instruction.op === 0x0d)
          next = updateLevel(next, { nextScene: true });
        if (instruction.op === 0x11)
          next = updateLevel(next, { endFile: true });
        cursor = { ...cursor, phase: next };
      }
    }
    return send({ kind: 'yield', reason: 'budget' });
  }

  private destination(target: EexTarget): boolean {
    return (
      this.document.scenes[target.scene]?.sections[target.section]?.body[
        target.index
      ]?.off === target.off
    );
  }

  private invocation(cursor: EexCursor<P>): EexInvocation | undefined {
    const phase = cursor.phase;
    if (phase.kind !== 'select' && phase.kind !== 'body') return undefined;
    const scene = phase.kind === 'body' ? phase.scene : cursor.scene;
    const section = this.document.scenes[scene]?.sections[phase.section];
    if (!section) return undefined;
    const body = phase.kind === 'body';
    const instruction = body
      ? phase.checkingIf
        ? section.body[phase.pc]?.cond
        : section.body[phase.pc]
      : section.conditions[phase.pc];
    if (!instruction) return undefined;
    return {
      instruction,
      nextOp:
        body && !phase.checkingIf ? section.body[phase.pc + 1]?.op : undefined,
      site: {
        file: this.document.file,
        scenarioIndex: this.document.scenario_index,
        scenarioKind: this.document.kind,
        activeScene: cursor.scene,
        scene,
        section: phase.section,
        pc: phase.pc,
        block: body
          ? phase.checkingIf
            ? 'if-condition'
            : 'body'
          : 'section-condition',
        depth: body ? phase.levels.length - 1 : 0,
        offset: instruction.off,
        opcode: instruction.op,
        operation: instruction.name,
        extension: instruction.ext?.sub,
        specialFunction:
          instruction.op === 0x71 ? (instruction.args[0] as number) : undefined,
      },
    };
  }
}
