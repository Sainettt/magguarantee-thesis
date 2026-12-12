// docs/14 §26.7 — the «Zespół» option: the name, the muted «nieaktywny» badge
// for an inactive team (not in the text, not searched), the order.

import { describe, expect, it } from 'vitest';

import { searchSelectOptionMatches } from '@/components/ui/searchSelectModel';

import { teamOption, teamOptions } from './teamOption';

const BADGE = 'INACTIVE-BADGE';

describe('teamOption', () => {
  it('an active team — the name, no badge', () => {
    expect(teamOption({ id: 't1', name: 'Północ', active: true }, { inactiveBadge: BADGE })).toEqual({
      value: 't1',
      label: 'Północ',
    });
  });

  it('an inactive team — the badge, the name without a suffix', () => {
    const option = teamOption({ id: 't2', name: '1.2.2', active: false }, { inactiveBadge: BADGE });
    expect(option.label).toBe('1.2.2');
    expect(option.badge).toBe(BADGE);
  });

  it('found by the name (diacritics ignored), not by the badge', () => {
    const option = teamOption({ id: 't1', name: 'Północ', active: false }, { inactiveBadge: 'nieaktywny' });
    expect(searchSelectOptionMatches(option, 'polnoc')).toBe(true);
    expect(searchSelectOptionMatches(option, 'nieaktywny')).toBe(false);
  });

  it('teamOptions keeps the order', () => {
    const options = teamOptions(
      [
        { id: 'b', name: 'Zachód', active: true },
        { id: 'a', name: 'Austria', active: true },
      ],
      { inactiveBadge: BADGE },
    );
    expect(options.map((o) => o.value)).toEqual(['b', 'a']);
  });
});
