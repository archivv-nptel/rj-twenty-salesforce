import { normalizeProspectDomain } from '../f66-partner-prm-deal-reg.service';
it('reserves equivalent host representations under one key', () => {
  for (const domain of [
    'https://www.Globex.example.com/path',
    'GLOBEX.example.com.',
    'globex.example.com',
  ]) {
    expect(normalizeProspectDomain(domain)).toBe('globex.example.com');
  }
});
it.each([
  'https://user@other.example',
  'bad..domain',
  'unqualified',
  '127.0.0.1',
])('rejects ambiguous prospect %s', (domain) => {
  expect(() => normalizeProspectDomain(domain)).toThrow();
});
