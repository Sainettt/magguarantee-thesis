// «Moja firma» (`/carrier/company`, docs/14 §27.12, docs/42 §6.1 п. 10, P10,
// P12, stage 7) — what the read-only page shows, from `GET /carriers/me`
// (`MyCarrierDto`): the sections, their rows in order, and what each value is.
// The page turns it into <EntityDetailSections> with the `entity-detail-values`
// helpers; this module holds the rules, so they are unit-tested without a DOM
// (`myCompanySections.test.ts`).
//
//   Firma        Firma (`company ?? name`) · NIP (mono) · VAT-ID (mono) ·
//                Adres firmy · Rejestr firmy
//   Kontakt      Osoba kontaktowa · Telefon (`tel:`) · E-mail · E-mail zleceń
//   Finanse      Konto EUR (IBAN, mono, groups of 4) · Konto PLN (mono) ·
//                Suma ubezpieczenia OCP (`formatEur`)
//   Twój opiekun the opiekun's contact, or «—» without one (decision Y6)
//   Flota        Ciągniki · Naczepy · Kierowcy — counts, each a link to its
//                «Flota» tab (`?tab=`), a static «Do uzupełnienia» when the
//                tab holds marked records (`pendingFleet`)
//
// Labels are the existing `carriers.fields.*` (+ `carriers.documents.registry`
// for the register, `carrier.fleetTabs.*` for the fleet rows) — no new field
// keys (§27.12).
//
// Not shown (§27.12): login, id, `onboarding`, `missingDocuments`, archive
// fields, `numberOfVehicle`, `cabotageDe`, `paymentTerms` (P10) — and the
// internal data of owner decision 7 (team, planista, permits, assignment).
// The DTO does not even carry most of them.
//
// «Do uzupełnienia» — a field listed in `pendingFields` shows the static
// badge INSTEAD of its value (a deliberate exception to §19.10.1 «no marks for
// the carrier», only here and on Start); a placeholder e-mail without a mark
// is «—» (`displayEmail`). `pendingNotice` — the warning block above the
// sections («Część danych czeka na uzupełnienie…» + the opiekun link).

import type { CarrierPendableField, MyCarrierDto } from '@magguarantee/shared';

import { fleetTabHref } from '@/lib/carrier/startAttention';
import type { FleetTab } from '@/lib/carrier/fleetUrl';
import { displayEmail } from '@/lib/format/email';
import { formatIban } from '@/lib/format/iban';
import { telHref } from '@/lib/format/telHref';

/** The company register as the page prints it. */
export type MyCompanyRegistry =
  /** «CEIDG» / «KRS» — `labelKey` under `carriers.documents`. */
  | { kind: 'ceidg' | 'krs'; labelKey: string }
  /** «Rejestr zagraniczny — {kraj}» + the details line under it. */
  | { kind: 'foreign'; country: string | null; details: string | null };

export type MyCompanyValue =
  /** Plain text; `null` / blank → «—». */
  | { kind: 'text'; text: string | null }
  /** Monospace (NIP, VAT-ID, account numbers); `null` / blank → «—». */
  | { kind: 'mono'; text: string | null }
  /** A phone — a `tel:` link when it has digits, else text. */
  | { kind: 'phone'; text: string | null; href: string | null }
  /** «€ 250 000,00» (`formatEur`). */
  | { kind: 'eur'; amount: number }
  /** `null` — no register chosen («—»). */
  | { kind: 'registry'; registry: MyCompanyRegistry | null }
  /** The static «Do uzupełnienia» in place of the value. */
  | { kind: 'pending' }
  /** The opiekun's contact (<OpiekunContact>); `null` → «—» (Y6). */
  | {
      kind: 'opiekun';
      opiekun: { name: string | null; email: string } | null;
      /** The mail subject «MAGGuarantee — {company}». */
      company: string;
    }
  /** A fleet count — a link to its «Flota» tab; `pending` marked records there. */
  | { kind: 'fleet'; tab: FleetTab; count: number; href: string; pending: number };

export interface MyCompanyRow {
  /** Stable React key (the DTO field, or the fleet tab). */
  key: string;
  /** Full i18n key of the label. */
  labelKey: string;
  value: MyCompanyValue;
}

export type MyCompanySectionKey = 'company' | 'contact' | 'finance' | 'opiekun' | 'fleet';

export interface MyCompanySection {
  key: MyCompanySectionKey;
  /** Full i18n key of the section title. */
  titleKey: string;
  rows: MyCompanyRow[];
}

export interface MyCompanyModel {
  /** Any `pendingFields` — the warning block above the sections. */
  pendingNotice: boolean;
  sections: MyCompanySection[];
}

/** `carriers.documents.*` — the label of a CEIDG / KRS register. */
const REGISTRY_LABEL_KEY = { ceidg: 'registryCeidg', krs: 'registryKrs' } as const;

/** The «Flota» rows in the §27.12 order, with their `pendingFleet` count. */
const FLEET_ROWS: readonly FleetTab[] = ['vehicles', 'trailers', 'drivers'];

const field = (key: string) => `carriers.fields.${key}`;

function registryOf(carrier: MyCarrierDto): MyCompanyRegistry | null {
  switch (carrier.registryKind) {
    case 'ceidg':
    case 'krs':
      return { kind: carrier.registryKind, labelKey: REGISTRY_LABEL_KEY[carrier.registryKind] };
    case 'foreign':
      return {
        kind: 'foreign',
        country: carrier.registryCountry?.trim() || null,
        details: carrier.registryDetails?.trim() || null,
      };
    default:
      return null;
  }
}

export function myCompanySections(carrier: MyCarrierDto): MyCompanyModel {
  const pending = new Set(carrier.pendingFields);
  /** The value, or the static badge when the field waits for myfloat. */
  const marked = (key: CarrierPendableField, value: MyCompanyValue): MyCompanyValue =>
    pending.has(key) ? { kind: 'pending' } : value;

  const company = carrier.company?.trim() || carrier.name?.trim() || null;

  return {
    pendingNotice: carrier.pendingFields.length > 0,
    sections: [
      {
        key: 'company',
        titleKey: 'carrier.company.sections.company',
        rows: [
          { key: 'company', labelKey: field('company'), value: { kind: 'text', text: company } },
          {
            key: 'nip',
            labelKey: field('nip'),
            value: marked('nip', { kind: 'mono', text: carrier.nip }),
          },
          { key: 'vatId', labelKey: field('vatId'), value: { kind: 'mono', text: carrier.vatId } },
          {
            key: 'companyAddress',
            labelKey: field('companyAddress'),
            value: marked('companyAddress', { kind: 'text', text: carrier.companyAddress }),
          },
          {
            key: 'registry',
            labelKey: 'carriers.documents.registry',
            value: { kind: 'registry', registry: registryOf(carrier) },
          },
        ],
      },
      {
        key: 'contact',
        titleKey: 'carrier.company.sections.contact',
        rows: [
          {
            key: 'contactPerson',
            labelKey: field('contactPerson'),
            value: marked('contactPerson', { kind: 'text', text: carrier.contactPerson }),
          },
          {
            key: 'phone',
            labelKey: field('phone'),
            value: marked('phone', {
              kind: 'phone',
              text: carrier.phone?.trim() || null,
              href: telHref(carrier.phone),
            }),
          },
          {
            key: 'email',
            labelKey: field('email'),
            value: marked('email', { kind: 'text', text: displayEmail(carrier.email) }),
          },
          {
            key: 'ordersEmail',
            labelKey: field('ordersEmail'),
            value: marked('ordersEmail', { kind: 'text', text: displayEmail(carrier.ordersEmail) }),
          },
        ],
      },
      {
        key: 'finance',
        titleKey: 'carrier.company.sections.finance',
        rows: [
          {
            key: 'accountEur',
            labelKey: field('accountEur'),
            value: marked('accountEur', { kind: 'mono', text: formatIban(carrier.accountEur) || null }),
          },
          {
            key: 'accountPln',
            labelKey: field('accountPln'),
            value: { kind: 'mono', text: carrier.accountPln },
          },
          {
            key: 'insuranceValue',
            labelKey: field('insuranceValue'),
            value: marked('insuranceValue', { kind: 'eur', amount: carrier.insuranceValue }),
          },
        ],
      },
      {
        key: 'opiekun',
        titleKey: 'carrier.opiekun.title',
        rows: [
          {
            key: 'opiekun',
            labelKey: field('opiekun'),
            value: {
              kind: 'opiekun',
              opiekun:
                carrier.opiekun && carrier.opiekun.email.trim() !== ''
                  ? { name: carrier.opiekun.name, email: carrier.opiekun.email.trim() }
                  : null,
              company: company ?? '',
            },
          },
        ],
      },
      {
        key: 'fleet',
        titleKey: 'carrier.company.sections.fleet',
        rows: FLEET_ROWS.map((tab) => ({
          key: tab,
          labelKey: `carrier.fleetTabs.${tab}`,
          value: {
            kind: 'fleet',
            tab,
            count: carrier.fleet[tab],
            href: fleetTabHref(tab),
            pending: carrier.pendingFleet[tab],
          },
        })),
      },
    ],
  };
}
