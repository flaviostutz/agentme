import { plainText } from './rest';

describe('plainText', () => {
  it('compares the emoji Azure DevOps stores as numeric entities with the ones sent', () => {
    expect(plainText('<p>&#128308; 7 &#x1F7E1; 0</p>')).toBe(plainText('<p>🔴 7 🟡 0</p>'));
  });

  it('keeps an entity outside the Unicode range as it is', () => {
    expect(plainText('&#99999999;')).toBe('&#99999999;');
  });
});
