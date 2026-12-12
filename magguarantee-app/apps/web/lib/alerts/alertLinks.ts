// «Alerty» rows (docs/13 Alerts, docs/30 §6 «Этап 3»): the label key of every
// `docType` and where a row leads.
//
// `docType` of a file-backed alert is `<kind>.<category>` (`carrier.insurance`,
// `driver.adr`, …) — next-intl reads the dot as nesting, so
// the labels live under `alerts.docType.<kind>.<category>`; the two
// entity-field alerts keep their flat ids (`vehicle_fuel_card`,
// `driver_license`). No vehicle FILE alerts since 2026-11-12: umowa GPS /
// porozumienie have no expiry, so `vehicle.gps` / `vehicle.agreement` left the
// enum and their labels left both bundles — the fuel card is the only vehicle
// alert. No trailer FILE alert since 2026-11-23 either: certyfikat XL has no
// expiry, so `trailer.cert_xl` left the enum and its label left both bundles
// (a «Jest, nieważny» certificate never alerts — docs/14 §19.15 D5).
// `alertLinks.test.ts` keeps the labels and the enum one-to-one.
//
// A file-backed alert (it carries `attachmentId`) opens the carrier's
// «Dokumenty» tab in the opiekun drill-down — where the file is replaced or its
// date fixed. The drill-down is addressed by the carrier LOGIN, which the
// alert does not carry; the caller resolves it from the opiekun fleet cache.
// Without a login (cold cache) and for the two entity-field alerts the row
// falls back to the owning entity's list page, as before.

import type { AlertDocType, AlertItem } from '@magguarantee/shared';

/** next-intl key of a docType label, relative to the `alerts` namespace. */
export function alertDocTypeLabelKey(docType: AlertDocType): `docType.${AlertDocType}` {
  return `docType.${docType}`;
}

/** Entity kind → the list page where the user can open + edit it. */
export const ALERT_ENTITY_HREF: Readonly<Record<AlertItem['entityKind'], string>> = {
  carrier: '/employee/carriers',
  vehicle: '/employee/vehicles',
  trailer: '/employee/trailers',
  driver: '/employee/drivers',
};

/** The «Dokumenty» tab of one carrier in the opiekun drill-down. */
export function carrierDocumentsTabHref(login: string): string {
  return `/employee/opieka/carriers/${encodeURIComponent(login)}?tab=documents`;
}

/** Where an alert row leads (see the header). */
export function alertHref(
  item: Pick<AlertItem, 'entityKind' | 'attachmentId' | 'carrierId'>,
  loginByCarrierId: ReadonlyMap<string, string>,
): string {
  if (item.attachmentId !== null) {
    const login = loginByCarrierId.get(item.carrierId);
    if (login) return carrierDocumentsTabHref(login);
  }
  return ALERT_ENTITY_HREF[item.entityKind];
}
