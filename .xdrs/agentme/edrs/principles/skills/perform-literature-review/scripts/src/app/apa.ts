import type { Candidate } from './model';

// APA 7 helpers. Names come from OpenAlex display names ("Laura J Damschroder"); the last
// token is taken as the surname, so compound surnames may be split imperfectly.

export type Name = { surname: string; initials: string };

const PARTICLES = new Set(['da', 'de', 'del', 'der', 'di', 'do', 'dos', 'du', 'la', 'van', 'von']);

export const splitName = (displayName: string): Name => {
  const parts = displayName.trim().split(/\s+/u).filter(Boolean);
  if (parts.length <= 1) return { surname: parts[0] ?? displayName, initials: '' };
  let surnameStart = parts.length - 1;
  while (surnameStart > 1 && PARTICLES.has((parts[surnameStart - 1] ?? '').toLowerCase())) {
    surnameStart -= 1;
  }
  const given = parts.slice(0, surnameStart);
  const initials = given
    .flatMap((part) =>
      part.split('-').map((piece) => (piece[0] === undefined ? '' : `${piece[0].toUpperCase()}.`)),
    )
    .join(' ');
  return { surname: parts.slice(surnameStart).join(' '), initials };
};

const formatName = (name: Name): string =>
  name.initials === '' ? name.surname : `${name.surname}, ${name.initials}`;

// APA 7: up to 20 authors; 21 or more list the first 19, an ellipsis, then the last author.
export const formatAuthors = (authors: readonly string[]): string => {
  const names = authors.map((author) => formatName(splitName(author)));
  if (names.length === 0) return '';
  if (names.length === 1) return names[0] ?? '';
  if (names.length > 20) return `${names.slice(0, 19).join(', ')}, . . . ${names.at(-1) ?? ''}`;
  return `${names.slice(0, -1).join(', ')}, & ${names.at(-1) ?? ''}`;
};

const groupAuthor = (candidate: Candidate): string =>
  candidate.publisher ?? candidate.venue?.name ?? candidate.title.split(':')[0] ?? candidate.title;

const yearText = (candidate: Candidate): string =>
  candidate.year === null ? 'n.d.' : String(candidate.year);

// In-text narrative citation: "Silva (2021)", "Silva & Costa (2021)", "Silva et al. (2021)".
export const inTextNarrative = (candidate: Candidate): string => {
  const surnames = candidate.authors.map((author) => splitName(author).surname);
  const year = yearText(candidate);
  if (surnames.length === 0) return `${groupAuthor(candidate)} (${year})`;
  if (surnames.length === 1) return `${surnames[0] ?? ''} (${year})`;
  if (surnames.length === 2) return `${surnames[0] ?? ''} & ${surnames[1] ?? ''} (${year})`;
  return `${surnames[0] ?? ''} et al. (${year})`;
};

const ensurePeriod = (text: string): string => (/[.?!]$/u.test(text) ? text : `${text}.`);

const pages = (candidate: Candidate): string => {
  const first = candidate.biblio?.firstPage ?? null;
  const last = candidate.biblio?.lastPage ?? null;
  if (first === null) return '';
  return last === null || last === first ? first : `${first}–${last}`;
};

const journalPart = (candidate: Candidate): string => {
  const venue = candidate.venue?.name ?? null;
  if (venue === null) return '';
  const volume = candidate.biblio?.volume ?? null;
  const issue = candidate.biblio?.issue ?? null;
  let text = `*${venue}*`;
  if (volume !== null) text += `, *${volume}*`;
  if (issue !== null) text += `(${issue})`;
  const pageText = pages(candidate);
  if (pageText !== '') text += `, ${pageText}`;
  return `${text}.`;
};

const linkOf = (candidate: Candidate): string => {
  if (candidate.doi !== null) return `https://doi.org/${candidate.doi}`;
  return candidate.url ?? '';
};

export const formatReference = (candidate: Candidate): string => {
  const authors =
    candidate.authors.length > 0 ? formatAuthors(candidate.authors) : groupAuthor(candidate);
  const head = `${ensurePeriod(authors)} (${yearText(candidate)}).`;
  if (candidate.kind === 'grey') {
    const publisher =
      candidate.publisher !== null && candidate.publisher !== authors
        ? ` ${ensurePeriod(candidate.publisher)}`
        : '';
    return `${head} *${ensurePeriod(candidate.title)}*${publisher} ${linkOf(candidate)}`.trim();
  }
  const journal = journalPart(candidate);
  return `${head} ${ensurePeriod(candidate.title)}${journal === '' ? '' : ` ${journal}`} ${linkOf(candidate)}`.trim();
};

export const sortKey = (candidate: Candidate): string => {
  const first = candidate.authors[0];
  const lead = first === undefined ? groupAuthor(candidate) : splitName(first).surname;
  return `${lead.toLowerCase()}|${yearText(candidate)}|${candidate.title.toLowerCase()}`;
};
