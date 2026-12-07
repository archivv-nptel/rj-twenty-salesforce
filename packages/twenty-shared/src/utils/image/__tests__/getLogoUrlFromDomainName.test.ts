import {
  getLogoUrlFromDomainName,
  sanitizeURL,
} from '@/utils/image/getLogoUrlFromDomainName';

describe('sanitizeURL', () => {
  test('should sanitize the URL correctly', () => {
    expect(sanitizeURL('http://example.com/')).toBe('example.com');
    expect(sanitizeURL('https://www.example.com/')).toBe('example.com');
    expect(sanitizeURL('www.example.com')).toBe('example.com');
    expect(sanitizeURL('example.com')).toBe('example.com');
    expect(sanitizeURL('example.com/')).toBe('example.com');
  });

  test('should handle undefined input', () => {
    expect(sanitizeURL(undefined)).toBe('');
  });
});

describe('getLogoUrlFromDomainName', () => {
  test('should return the correct logo URL for a given domain', () => {
    expect(getLogoUrlFromDomainName('example.com')).toBe(
      'http://localhost:3005/example.com',
    );

    expect(getLogoUrlFromDomainName('http://example.com/')).toBe(
      'http://localhost:3005/example.com',
    );

    expect(getLogoUrlFromDomainName('https://www.example.com/')).toBe(
      'http://localhost:3005/example.com',
    );

    expect(getLogoUrlFromDomainName('www.example.com')).toBe(
      'http://localhost:3005/example.com',
    );

    expect(getLogoUrlFromDomainName('example.com/')).toBe(
      'http://localhost:3005/example.com',
    );

    expect(getLogoUrlFromDomainName('apple.com')).toBe(
      'http://localhost:3005/apple.com',
    );

    expect(getLogoUrlFromDomainName('https://www.snowww.io')).toBe(
      'http://localhost:3005/snowww.io',
    );
  });

  test('should handle undefined input', () => {
    expect(getLogoUrlFromDomainName(undefined)).toBe(undefined);
  });
});
