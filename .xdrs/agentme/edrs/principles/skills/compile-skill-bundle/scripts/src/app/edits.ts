export type EditKind =
  | 'import-specifier'
  | 'path-literal'
  | 'link'
  | 'link-to-text'
  | 'path-mention'
  | 'makefile-inline'
  | 'prose'
  | 'python-import'
  | 'entry-point'
  | 'preflight'
  | 'frontmatter';

export type Edit = {
  start: number;
  end: number;
  after: string;
  kind: EditKind;
  comment: string;
};

// An edit as recorded in bundling.json: offsets refer to the compiled text so the edit can be reversed.
export type AppliedEdit = {
  kind: EditKind;
  before: string;
  after: string;
  comment: string;
  targetStart: number;
  targetEnd: number;
};

// Applies non-overlapping edits; overlapping edits are a programming error in the caller.
export const applyEdits = (
  text: string,
  edits: readonly Edit[],
): { text: string; applied: readonly AppliedEdit[] } => {
  const sorted = [...edits].sort((left, right) => left.start - right.start);
  const result = sorted.reduce(
    (state, edit) => {
      if (edit.start < state.cursor) throw new Error(`overlapping edits at offset ${edit.start}`);
      const targetStart = state.out.length + (edit.start - state.cursor);
      const out = state.out + text.slice(state.cursor, edit.start) + edit.after;
      const applied: AppliedEdit = {
        kind: edit.kind,
        before: text.slice(edit.start, edit.end),
        after: edit.after,
        comment: edit.comment,
        targetStart,
        targetEnd: targetStart + edit.after.length,
      };
      return { out, cursor: edit.end, applied: [...state.applied, applied] };
    },
    { out: '', cursor: 0, applied: [] as readonly AppliedEdit[] },
  );
  return { text: result.out + text.slice(result.cursor), applied: result.applied };
};

// Undoes recorded edits on compiled text; the result must equal the source text.
export const revertEdits = (compiled: string, applied: readonly AppliedEdit[]): string =>
  [...applied]
    .sort((left, right) => right.targetStart - left.targetStart)
    .reduce(
      (text, edit) => text.slice(0, edit.targetStart) + edit.before + text.slice(edit.targetEnd),
      compiled,
    );
