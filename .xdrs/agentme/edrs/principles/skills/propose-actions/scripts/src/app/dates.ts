const DAY_MS = 86_400_000;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const isIsoDate = (text: string): boolean =>
  ISO_DATE.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`));

export const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

// Run name of a run folder: local-agnostic UTC start time, digits only (_core-adr-policy-023).
export const stampOf = (date: Date): string =>
  date.toISOString().slice(0, 19).replaceAll(/[-:T]/g, '');

// Whole days from `from` to `to` (both ISO dates); negative when `to` is earlier.
export const daysBetween = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );
