import { formatAuthors, formatReference, inTextNarrative, sortKey, splitName } from './apa';
import { candidate } from './world_mock';

describe('names', () => {
  it('splits names with particles and hyphens', () => {
    expect(splitName('Laura J Damschroder')).toEqual({ surname: 'Damschroder', initials: 'L. J.' });
    expect(splitName('Carlos A. da Silva')).toEqual({ surname: 'da Silva', initials: 'C. A.' });
    expect(splitName('Jean-Paul Sartre')).toEqual({ surname: 'Sartre', initials: 'J. P.' });
    expect(splitName('IPCC')).toEqual({ surname: 'IPCC', initials: '' });
  });

  it('formats author lists per APA 7', () => {
    expect(formatAuthors([])).toBe('');
    expect(formatAuthors(['Ana Silva'])).toBe('Silva, A.');
    expect(formatAuthors(['Ana Silva', 'Bruno Costa'])).toBe('Silva, A., & Costa, B.');
    const many = Array.from({ length: 22 }, (_, index) => `Ann Author${index + 1}`);
    const text = formatAuthors(many);
    expect(text).toContain('Author19, A., . . . Author22, A.');
    expect(text).not.toContain('Author20');
  });
});

describe('citations', () => {
  it('builds narrative in-text citations', () => {
    expect(inTextNarrative(candidate({ id: 'S1' }))).toBe('Silva et al. (2018)');
    expect(inTextNarrative(candidate({ id: 'S1', authors: ['Ana Silva', 'Bruno Costa'] }))).toBe(
      'Silva & Costa (2018)',
    );
    expect(inTextNarrative(candidate({ id: 'S1', authors: ['Ana Silva'], year: null }))).toBe(
      'Silva (n.d.)',
    );
    expect(
      inTextNarrative(candidate({ id: 'S1', authors: [], kind: 'grey', publisher: 'IPCC' })),
    ).toBe('IPCC (2018)');
  });

  it('formats journal and grey references', () => {
    expect(formatReference(candidate({ id: 'S1', authors: ['Ana Silva'] }))).toBe(
      'Silva, A. (2018). Title of S1. *Journal of Tests*, *12*(3), 45–67. https://doi.org/10.1000/s1',
    );
    expect(
      formatReference(
        candidate({
          id: 'S2',
          authors: ['Ana Silva'],
          biblio: null,
          doi: null,
          url: 'https://x.org/a',
          venue: null,
        }),
      ),
    ).toBe('Silva, A. (2018). Title of S2. https://x.org/a');
    expect(
      formatReference(
        candidate({
          id: 'S3',
          authors: ['Ana Silva'],
          biblio: { volume: null, issue: null, firstPage: '7', lastPage: '7' },
        }),
      ),
    ).toContain('*Journal of Tests*, 7.');
    const grey = candidate({
      id: 'S4',
      kind: 'grey',
      authors: [],
      publisher: 'IPCC',
      title: 'Climate Change 2022',
      doi: null,
      url: 'https://ipcc.ch/r',
    });
    expect(formatReference(grey)).toBe(
      'IPCC. (2022). *Climate Change 2022.* https://ipcc.ch/r'.replace('2022)', '2018)'),
    );
    const greyWithAuthor = candidate({
      id: 'S5',
      kind: 'grey',
      authors: ['Ana Silva'],
      publisher: 'World Bank',
      doi: null,
      url: 'https://wb.org/r',
    });
    expect(formatReference(greyWithAuthor)).toBe(
      'Silva, A. (2018). *Title of S5.* World Bank. https://wb.org/r',
    );
  });

  it('sorts by lead surname then year', () => {
    expect(sortKey(candidate({ id: 'S1', authors: [], publisher: 'IPCC' }))).toBe(
      'ipcc|2018|title of s1',
    );
  });
});
