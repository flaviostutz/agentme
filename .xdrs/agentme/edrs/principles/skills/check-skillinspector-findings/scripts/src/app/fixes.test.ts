import { parseFixes } from './fixes';
import { HaltError } from './scan-skill';

describe('parseFixes', () => {
  it('reads a key to text object and tidies the white space (acceptance)', () => {
    expect(parseFixes('{"demo:AR3:SKILL.md:9": "  Reword\\nthe   edge case line. "}')).toEqual({
      'demo:AR3:SKILL.md:9': 'Reword the edge case line.',
    });
  });

  it.each([
    ['not json', 'not valid JSON'],
    ['[]', 'must be a JSON object'],
    ['null', 'must be a JSON object'],
    ['{"k": 3}', 'non-empty text'],
    ['{"k": "  "}', 'non-empty text'],
    [`{"k": "${Array.from({ length: 16 }, () => 'w').join(' ')}"}`, 'longer than 15 words'],
    [`{"k": "${'x'.repeat(201)}"}`, 'longer than 15 words or 200 characters'],
  ])('halts on the invalid fixes %#, naming the problem (adversarial/invalid)', (text, message) => {
    expect(() => parseFixes(text)).toThrow(HaltError);
    expect(() => parseFixes(text)).toThrow(message);
  });

  it('accepts exactly 15 words (edge case)', () => {
    const text = Array.from({ length: 15 }, () => 'w').join(' ');
    expect(parseFixes(JSON.stringify({ k: text }))).toEqual({ k: text });
  });
});
