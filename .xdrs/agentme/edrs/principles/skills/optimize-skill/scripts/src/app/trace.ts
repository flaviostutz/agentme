import { TRACE_SCHEMA_VERSION } from '../shared/constants';
import { usageError } from '../shared/errors';

// Harness-neutral trace: the only input of the digest. Holds names, sizes and counts, never content.
export type Call = {
  readonly tool: string;
  readonly argKeys: readonly string[];
  readonly argHash: string;
  readonly resultChars: number;
  readonly error: boolean;
  readonly empty: boolean;
  // File paths and script names touched by the call, used to tell which skill resources were used.
  readonly touched: readonly string[];
};

// One turn is one model message; its calls were issued together as one batch.
export type Turn = {
  readonly index: number;
  readonly startMs: number;
  readonly sidechain: boolean;
  readonly inTokens: number;
  readonly outTokens: number;
  readonly calls: readonly Call[];
};

export type Activation = {
  readonly name: string;
  readonly turn: number;
  readonly via: 'skill-tool' | 'file-read';
};

export type Trace = {
  readonly schemaVersion: number;
  readonly harness: string;
  readonly malformedLines: number;
  readonly activations: readonly Activation[];
  readonly turns: readonly Turn[];
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

const isNum = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0;

const checkCall = (c: unknown, where: string): void => {
  if (!isRecord(c) || typeof c.tool !== 'string' || !isNum(c.resultChars)) {
    throw usageError(`invalid trace: ${where} needs tool (string) and resultChars (number >= 0)`);
  }
  if (typeof c.error !== 'boolean' || typeof c.empty !== 'boolean') {
    throw usageError(`invalid trace: ${where} needs error and empty booleans`);
  }
  if (!Array.isArray(c.argKeys) || !Array.isArray(c.touched) || typeof c.argHash !== 'string') {
    throw usageError(
      `invalid trace: ${where} needs argKeys, touched (arrays) and argHash (string)`,
    );
  }
};

const checkTurn = (t: unknown, i: number): void => {
  if (!isRecord(t) || t.index !== i) {
    throw usageError(`invalid trace: turns[${i}].index must equal its position`);
  }
  if (
    ![t.startMs, t.inTokens, t.outTokens].every((v) => isNum(v)) ||
    typeof t.sidechain !== 'boolean'
  ) {
    throw usageError(`invalid trace: turns[${i}] needs startMs, inTokens, outTokens and sidechain`);
  }
  if (!Array.isArray(t.calls)) {
    throw usageError(`invalid trace: turns[${i}].calls must be an array`);
  }
  for (const [j, c] of t.calls.entries()) {
    checkCall(c, `turns[${i}].calls[${j}]`);
  }
};

export const parseTrace = (text: string): Trace => {
  const data: unknown = ((): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      throw usageError('invalid trace: not valid JSON');
    }
  })();
  if (!isRecord(data) || data.schemaVersion !== TRACE_SCHEMA_VERSION) {
    throw usageError(`invalid trace: schemaVersion must be ${TRACE_SCHEMA_VERSION}`);
  }
  if (typeof data.harness !== 'string' || !isNum(data.malformedLines)) {
    throw usageError('invalid trace: harness (string) and malformedLines (number) are required');
  }
  if (!Array.isArray(data.turns) || !Array.isArray(data.activations)) {
    throw usageError('invalid trace: turns and activations must be arrays');
  }
  for (const [i, t] of data.turns.entries()) {
    checkTurn(t, i);
  }
  for (const [i, a] of data.activations.entries()) {
    const ok =
      isRecord(a) &&
      typeof a.name === 'string' &&
      isNum(a.turn) &&
      (a.via === 'skill-tool' || a.via === 'file-read');
    if (!ok) {
      throw usageError(`invalid trace: activations[${i}] needs name, turn and via`);
    }
  }
  return data as unknown as Trace;
};
