export const TRACE_SCHEMA_VERSION = 1;

// Skills that run the analysis itself; they are never the target of an analysis.
export const SELF_SKILLS: readonly string[] = ['optimize-skill', 'refine-plan-mode'];

// Tools without side effects: consecutive single-call turns made only of these can be batched.
export const READ_ONLY_TOOLS: readonly string[] = [
  'Read',
  'Grep',
  'Glob',
  'WebFetch',
  'WebSearch',
  'LS',
];

export const TOP_RESULTS = 5;
export const TOP_SLOW_TURNS = 3;
export const MIN_REPEATS = 2;
export const MIN_SEQUENTIAL_RUN = 2;
