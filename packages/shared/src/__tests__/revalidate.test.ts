import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { resolveRevalidateEndpoint } from '../price-engine/revalidate';

describe('resolveRevalidateEndpoint (legacy base-URL vs full endpoint parity)', () => {
  it('maps legacy base URLs (prod Coolify value) to the card endpoint', () => {
    expect(resolveRevalidateEndpoint('https://tcgmaster.com')).toBe('https://tcgmaster.com/api/revalidate/card');
    expect(resolveRevalidateEndpoint('https://tcgmaster.com/')).toBe('https://tcgmaster.com/api/revalidate/card');
    expect(resolveRevalidateEndpoint('  http://web:3000  ')).toBe('http://web:3000/api/revalidate/card');
  });

  it('keeps explicit endpoint URLs untouched', () => {
    expect(resolveRevalidateEndpoint('https://tcgmaster.com/api/revalidate/card')).toBe(
      'https://tcgmaster.com/api/revalidate/card',
    );
  });

  it('returns null for unset or unparsable values instead of throwing', () => {
    expect(resolveRevalidateEndpoint(undefined)).toBeNull();
    expect(resolveRevalidateEndpoint('')).toBeNull();
    expect(resolveRevalidateEndpoint('not a url')).toBeNull();
  });

  it('is idempotent: resolving a resolved endpoint is a fixed point', () => {
    fc.assert(
      fc.property(fc.webUrl({ withQueryParameters: false, withFragments: false }), (u) => {
        const once = resolveRevalidateEndpoint(u);
        if (once === null) return;
        expect(resolveRevalidateEndpoint(once)).toBe(once);
      }),
    );
  });
});
