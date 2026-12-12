// «ID: {gpsId}» (`vehicles.gpsDevice.idLine`, docs/14 stage-13 note after
// §20.9.4) with the VALUE in `font-mono` — next-intl takes only primitive ICU
// values, so the message is rendered with a marker in place of `{gpsId}` and
// split around it; the caller wraps the real value. Keeps the translators'
// word order (the value may sit anywhere in the template).

/** Invisible separator — never part of a device ID typed by a user. */
export const GPS_ID_VALUE_MARKER = '⁣';

/**
 * The text before / after the value in a template rendered with
 * {@link GPS_ID_VALUE_MARKER}. A template without the value (a broken
 * translation) → the whole text before, so the caller still shows the ID.
 */
export function splitAroundValue(
  rendered: string,
  marker: string = GPS_ID_VALUE_MARKER,
): { before: string; after: string } {
  const i = rendered.indexOf(marker);
  if (i < 0) return { before: rendered, after: '' };
  return { before: rendered.slice(0, i), after: rendered.slice(i + marker.length) };
}
