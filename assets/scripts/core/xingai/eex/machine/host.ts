import type { EexInstruction, EexKind } from '../decode/decode';

export interface EexProtocol {
  readonly effect: unknown;
  readonly effectReply: unknown;
  readonly input: unknown;
  readonly inputReply: unknown;
  readonly continuation: unknown;
  readonly transition: unknown;
}

export interface EexSite {
  readonly file: string;
  readonly scenarioIndex: number;
  readonly scenarioKind: EexKind;
  readonly activeScene: number;
  readonly scene: number;
  readonly section: number;
  readonly pc: number;
  readonly block: 'section-condition' | 'if-condition' | 'body';
  readonly depth: number;
  readonly offset: number;
  readonly opcode: number;
  readonly operation: string;
  readonly extension?: number;
  readonly specialFunction?: number;
}

export interface EexInvocation {
  readonly site: EexSite;
  readonly instruction: EexInstruction;
  /** Next physical opcode in this body. Condition invocations have no lookahead. */
  readonly nextOp?: number;
}

export interface EexWaitToken {
  readonly generation: number;
  readonly waitId: number;
}

export type EexRequest<P extends EexProtocol> =
  | { readonly kind: 'effect'; readonly payload: P['effect'] }
  | { readonly kind: 'input'; readonly payload: P['input'] };

export type EexReply<P extends EexProtocol> = EexWaitToken &
  (
    | { readonly kind: 'effect'; readonly payload: P['effectReply'] }
    | { readonly kind: 'input'; readonly payload: P['inputReply'] }
  );

export type EexHandlerResult<P extends EexProtocol> =
  | {
      readonly kind: 'complete';
      readonly test?: boolean;
      /** A committed change that can affect the outcome of a later instruction. */
      readonly changed?: boolean;
      readonly effects?: readonly P['effect'][];
    }
  | {
      readonly kind: 'wait';
      readonly request: EexRequest<P>;
      /** Serializable handler data for resuming this instruction. */
      readonly continuation?: P['continuation'];
      readonly effects?: readonly P['effect'][];
    }
  | {
      readonly kind: 'transition';
      readonly transition: P['transition'];
      readonly effects?: readonly P['effect'][];
    }
  | { readonly kind: 'fault'; readonly reason: string };

export interface EexPending<P extends EexProtocol> {
  readonly token: EexWaitToken;
  readonly request: EexRequest<P>;
  readonly continuation?: P['continuation'];
}

export interface EexHandler<State, P extends EexProtocol> {
  execute(state: State, invocation: EexInvocation): EexHandlerResult<P>;
  /** Reject an invalid payload before making any changes to state. */
  resume?(
    state: State,
    invocation: EexInvocation,
    pending: EexPending<P>,
    reply: EexReply<P>,
  ): EexHandlerResult<P> | { readonly kind: 'reject'; readonly reason: string };
}

/**
 * Dispatches synchronous domain operations. For next_scene and goto_scenario the host
 * applies their immediate state changes, and the machine applies block control at END.
 * Requests, replies, continuations, effects and transitions are serializable values.
 */
export interface EexHost<State, P extends EexProtocol> {
  handler(instruction: EexInstruction): EexHandler<State, P> | undefined;
  endScenario?(state: State): void;
}
