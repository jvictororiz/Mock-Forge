import { describe, expect, it } from 'vitest';
import { shellQuoteForAdb, validateDeepLinkUri } from '../electron/services/logcatService';

describe('deep link shell quoting', () => {
  it('quotes query strings and intent URIs for the device shell', () => {
    // adb shell joins args and the phone's sh parses them: unquoted,
    // & and ; split the URI into separate shell commands.
    expect(shellQuoteForAdb('myapp://x?a=1&b=2')).toBe(`'myapp://x?a=1&b=2'`);
    expect(shellQuoteForAdb('intent://scan/#Intent;scheme=zxing;end'))
      .toBe(`'intent://scan/#Intent;scheme=zxing;end'`);
    expect(shellQuoteForAdb('myapp://x?q=$(reboot)')).toBe(`'myapp://x?q=$(reboot)'`);
    expect(shellQuoteForAdb("myapp://it's")).toBe(`'myapp://it'\\''s'`);
    expect(shellQuoteForAdb('myapp://ação/çã')).toBe(`'myapp://ação/çã'`);
  });

  it('validates scheme and rejects raw spaces/control characters', () => {
    expect(validateDeepLinkUri('myapp://screen?id=1')).toBeNull();
    expect(validateDeepLinkUri('intent://scan/#Intent;scheme=zxing;end')).toBeNull();
    expect(validateDeepLinkUri('https://example.com/a%20b')).toBeNull();
    expect(validateDeepLinkUri('www.example.com')).toMatch(/scheme/);
    expect(validateDeepLinkUri('myapp://hello world')).toMatch(/percent-encoded/);
    expect(validateDeepLinkUri('myapp://x\nreboot')).toMatch(/percent-encoded/);
    expect(validateDeepLinkUri('')).toMatch(/scheme/);
  });
});
