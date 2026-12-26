// The steps of a `description`: one numbered step per line; a fenced snippet keeps its lines and
// belongs to the step before it. `sources` cite a step by its position, so the validator and the
// renderer must count the same steps.
export type Step = { number: string; text: string; snippet: string[] };

const FENCE = /(^|\n)[ \t]*(```[^\n]*\n[\s\S]*?\n[ \t]*```)/gu;

export const parseSteps = (description: string | undefined): Step[] =>
  (description ?? '').split(FENCE).reduce<Step[]>((steps, part, index) => {
    if (index % 3 === 1) return steps;
    if (index % 3 === 2) {
      const snippet = part.split('\n').map((line) => `   ${line.trimEnd()}`);
      const last = steps.at(-1);
      return last === undefined
        ? [{ number: '', text: '', snippet }]
        : [...steps.slice(0, -1), { ...last, snippet: [...last.snippet, ...snippet] }];
    }
    return [
      ...steps,
      ...part
        .split(/\s*\n\s*|\s+(?=\d+[.)]\s)/u)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line): Step => {
          const [, number = '', text = line] = /^(\d+[.)])\s+(.*)$/u.exec(line) ?? [];
          return { number, text, snippet: [] };
        }),
    ];
  }, []);

// The steps that sources can cite, in order (a snippet before any step is not one).
export const citableSteps = (description: string | undefined): Step[] =>
  parseSteps(description).filter((step) => step.text !== '');
