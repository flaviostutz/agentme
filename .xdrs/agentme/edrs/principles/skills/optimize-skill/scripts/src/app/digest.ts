import {
  MIN_REPEATS,
  MIN_SEQUENTIAL_RUN,
  READ_ONLY_TOOLS,
  SELF_SKILLS,
  TOP_RESULTS,
  TOP_SLOW_TURNS,
  TRACE_SCHEMA_VERSION,
} from '../shared/constants';
import { usageError } from '../shared/errors';

import type { Call, Trace, Turn } from './trace';

export type SkillInfo = {
  readonly words: number;
  readonly scripts: readonly string[];
  readonly references: readonly string[];
};

export type Digest = {
  readonly schemaVersion: number;
  readonly harness: string;
  readonly malformedLines: number;
  readonly target: string;
  readonly targetCandidates: readonly string[];
  readonly activatedVia: string;
  readonly window: { readonly fromTurn: number; readonly toTurn: number; readonly turns: number };
  readonly totals: {
    readonly calls: number;
    readonly errors: number;
    readonly emptyResults: number;
    readonly resultChars: number;
    readonly outTokens: number;
    readonly firstInTokens: number;
    readonly peakInTokens: number;
  };
  readonly batches: { readonly parallelTurns: number; readonly singleCallTurns: number };
  readonly sequentialIndependent: readonly {
    readonly fromTurn: number;
    readonly toTurn: number;
    readonly tools: readonly string[];
  }[];
  readonly repeatedCalls: readonly {
    readonly tool: string;
    readonly argKeys: readonly string[];
    readonly count: number;
    readonly turns: readonly number[];
    readonly errors: number;
  }[];
  readonly errors: readonly { readonly turn: number; readonly tool: string }[];
  readonly emptyResults: readonly { readonly turn: number; readonly tool: string }[];
  readonly largestResults: readonly {
    readonly turn: number;
    readonly tool: string;
    readonly resultChars: number;
  }[];
  readonly slowTurns: readonly { readonly turn: number; readonly durationMs: number }[];
  readonly subagent: {
    readonly turns: number;
    readonly calls: number;
    readonly resultChars: number;
  };
  readonly skillsInWindow: readonly string[];
  readonly skill: {
    readonly words: number;
    readonly scriptsUsed: readonly string[];
    readonly scriptsUnused: readonly string[];
    readonly referencesRead: readonly string[];
    readonly referencesUnread: readonly string[];
  } | null;
};

const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

const allCalls = (turns: readonly Turn[]): readonly (Call & { readonly turn: number })[] =>
  turns.flatMap((t) => t.calls.map((c) => ({ ...c, turn: t.index })));

const pickTarget = (
  trace: Trace,
  requested: string | undefined,
): { name: string; turn: number; via: string } => {
  const candidates = trace.activations.filter((a) => !SELF_SKILLS.includes(a.name));
  const matching =
    requested === undefined ? candidates : candidates.filter((a) => a.name === requested);
  const last = matching.at(-1);
  if (last === undefined) {
    throw usageError(
      requested === undefined
        ? 'no skill activation found in the trace (Skill call or SKILL.md read); pass --target <name>'
        : `skill "${requested}" has no activation in the trace`,
    );
  }
  return { name: last.name, turn: last.turn, via: last.via };
};

const sequentialRuns = (turns: readonly Turn[]): Digest['sequentialIndependent'] => {
  const batchable = (t: Turn): boolean =>
    !t.sidechain && t.calls.length > 0 && t.calls.every((c) => READ_ONLY_TOOLS.includes(c.tool));
  const runs = turns.reduce<Turn[][]>((acc, t) => {
    if (!batchable(t)) {
      return [...acc, []];
    }
    const head = acc.slice(0, -1);
    const current = acc.at(-1) ?? [];
    return [...head, [...current, t]];
  }, []);
  return runs
    .filter((r) => r.length >= MIN_SEQUENTIAL_RUN)
    .map((r) => ({
      fromTurn: r[0].index,
      toTurn: (r.at(-1) ?? r[0]).index,
      tools: unique(r.flatMap((t) => t.calls.map((c) => c.tool))),
    }));
};

const repeated = (calls: ReturnType<typeof allCalls>): Digest['repeatedCalls'] => {
  const groups = Map.groupBy(calls, (c) => `${c.tool}|${c.argHash}`);
  return [...groups.values()]
    .filter((g) => g.length >= MIN_REPEATS)
    .map((g) => ({
      tool: g[0].tool,
      argKeys: g[0].argKeys,
      count: g.length,
      turns: g.map((c) => c.turn),
      errors: g.filter((c) => c.error).length,
    }))
    .sort((a, b) => b.count - a.count);
};

const skillUsage = (
  info: SkillInfo | undefined,
  calls: ReturnType<typeof allCalls>,
): Digest['skill'] => {
  if (info === undefined) {
    return null;
  }
  const touched = calls.flatMap((c) => c.touched);
  const used = (name: string): boolean => touched.some((t) => t === name || t.endsWith(`/${name}`));
  return {
    words: info.words,
    scriptsUsed: info.scripts.filter((n) => used(n)),
    scriptsUnused: info.scripts.filter((s) => !used(s)),
    referencesRead: info.references.filter((n) => used(n)),
    referencesUnread: info.references.filter((r) => !used(r)),
  };
};

export const buildDigest = (trace: Trace, requestedTarget?: string, info?: SkillInfo): Digest => {
  const target = pickTarget(trace, requestedTarget);
  const nextSelf = trace.activations.find(
    (a) => SELF_SKILLS.includes(a.name) && a.turn > target.turn,
  );
  const toTurn =
    nextSelf === undefined ? trace.turns.length - 1 : Math.max(target.turn, nextSelf.turn - 1);
  const turns = trace.turns.slice(target.turn, toTurn + 1);
  const calls = allCalls(turns);
  const main = turns.filter((t) => !t.sidechain);
  const sub = turns.filter((t) => t.sidechain);
  const inTokens = main.map((t) => t.inTokens);
  const slow = turns
    .map((t, i) => ({
      turn: t.index,
      durationMs: (turns[i + 1]?.startMs ?? t.startMs) - t.startMs,
    }))
    .filter((t) => t.durationMs > 0)
    .sort((a, b) => b.durationMs - a.durationMs)
    .slice(0, TOP_SLOW_TURNS);
  return {
    schemaVersion: TRACE_SCHEMA_VERSION,
    harness: trace.harness,
    malformedLines: trace.malformedLines,
    target: target.name,
    targetCandidates: unique(
      trace.activations.filter((a) => !SELF_SKILLS.includes(a.name)).map((a) => a.name),
    ),
    activatedVia: target.via,
    window: { fromTurn: target.turn, toTurn, turns: turns.length },
    totals: {
      calls: calls.length,
      errors: calls.filter((c) => c.error).length,
      emptyResults: calls.filter((c) => c.empty).length,
      resultChars: sum(calls.map((c) => c.resultChars)),
      outTokens: sum(main.map((t) => t.outTokens)),
      firstInTokens: inTokens[0] ?? 0,
      peakInTokens: Math.max(0, ...inTokens),
    },
    batches: {
      parallelTurns: turns.filter((t) => t.calls.length > 1).length,
      singleCallTurns: turns.filter((t) => t.calls.length === 1).length,
    },
    sequentialIndependent: sequentialRuns(turns),
    repeatedCalls: repeated(calls),
    errors: calls.filter((c) => c.error).map((c) => ({ turn: c.turn, tool: c.tool })),
    emptyResults: calls.filter((c) => c.empty).map((c) => ({ turn: c.turn, tool: c.tool })),
    largestResults: [...calls]
      .sort((a, b) => b.resultChars - a.resultChars)
      .slice(0, TOP_RESULTS)
      .map((c) => ({ turn: c.turn, tool: c.tool, resultChars: c.resultChars })),
    slowTurns: slow,
    subagent: {
      turns: sub.length,
      calls: sum(sub.map((t) => t.calls.length)),
      resultChars: sum(sub.flatMap((t) => t.calls.map((c) => c.resultChars))),
    },
    skillsInWindow: unique(
      trace.activations.filter((a) => a.turn >= target.turn && a.turn <= toTurn).map((a) => a.name),
    ),
    skill: skillUsage(info, calls),
  };
};
