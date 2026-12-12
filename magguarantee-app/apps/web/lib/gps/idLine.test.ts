// «ID: {gpsId}» with the value in `font-mono` (docs/14 stage-13 note after
// §20.9.4): the template is rendered with a marker and split around it — on
// the REAL bundles, so a translation that moves or drops `{gpsId}` is caught.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { describe, expect, it } from 'vitest';

import { GPS_ID_VALUE_MARKER, splitAroundValue } from './idLine';

function load(locale: 'pl' | 'en'): AbstractIntlMessages {
  const file = fileURLToPath(new URL(`../../messages/${locale}.json`, import.meta.url));
  return JSON.parse(readFileSync(file, 'utf8')) as AbstractIntlMessages;
}

describe('splitAroundValue', () => {
  it('splits around the marker, wherever the value sits', () => {
    expect(splitAroundValue(`ID: ${GPS_ID_VALUE_MARKER}`)).toEqual({ before: 'ID: ', after: '' });
    expect(splitAroundValue(`(${GPS_ID_VALUE_MARKER}) ID`)).toEqual({ before: '(', after: ') ID' });
  });

  it('a template without the value → all of it before (the caller still shows the ID)', () => {
    expect(splitAroundValue('ID')).toEqual({ before: 'ID', after: '' });
  });

  it('the marker is one non-whitespace character (not eaten by a trim)', () => {
    expect(GPS_ID_VALUE_MARKER.trim()).not.toBe('');
    expect(GPS_ID_VALUE_MARKER).toHaveLength(1);
  });
});

describe.each(['pl', 'en'] as const)('%s — vehicles.gpsDevice.idLine', (locale) => {
  const t = createTranslator({ locale, messages: load(locale) });

  it('renders «ID: » before the value, nothing after', () => {
    expect(splitAroundValue(t('vehicles.gpsDevice.idLine', { gpsId: GPS_ID_VALUE_MARKER }))).toEqual({
      before: 'ID: ',
      after: '',
    });
  });
});
