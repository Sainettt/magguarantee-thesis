// docs/14 §19.17 (docs/39 stage 3) — the wiring the vitest node setup cannot
// render (no jsdom): read the sources, comments stripped, and pin what the
// acceptance asks for — the carrier «Aktywny» is gone everywhere (the fleet's
// «Wyłącz» stays), the list has its «Robocze / Archiwum» switch and rights,
// the form maps 409 CARRIER_LOGIN_ARCHIVED onto «Login», the badge sits in
// every wniosek / wyjazd surface that names the carrier, and the opiekun
// wyjazdy list understands `?open=`.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function code(file: string): string {
  const src = readFileSync(resolve(WEB_ROOT, file), 'utf8');
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

const LIST = 'app/(employee)/employee/carriers/CarriersView.tsx';
const FORM = 'app/(employee)/employee/carriers/CarrierFormDialog.tsx';
const CARD_PAGE = 'app/(employee)/employee/opieka/carriers/[login]/OpiekunCarrierDetailView.tsx';
const ARCHIVED_CARD = 'app/(employee)/employee/opieka/carriers/[login]/ArchivedCarrierDetailView.tsx';

describe('§19.17.8 — no carrier «Aktywny» left', () => {
  it.each([
    LIST,
    FORM,
    'components/carriers/CarrierDetailModal.tsx',
    'components/opieka/OpiekunCarrierCard.tsx',
    CARD_PAGE,
  ])('%s', (file) => {
    const src = code(file);
    expect(src).not.toMatch(/carrier\??\.active\b|carrierStub\.aktywny|carrier\.aktywny/);
    expect(src).not.toMatch(/fields\.active'|filters\.(allActive|onlyActive|onlyInactive)/);
    expect(src).not.toMatch(/ActiveStatusRow|activeFilter|data-inactive|carrierConsequence/);
  });

  it('the list has no «Aktywny» column (the fleet tables of the card keep theirs)', () => {
    expect(code(LIST)).not.toMatch(/row\.active\b|id: 'active'/);
  });

  it('the form never registers nor sends `active`', () => {
    const src = code(FORM);
    expect(src).not.toMatch(/register\('active'\)|active:\s/);
    expect(code('lib/carriers/carrierForm.ts')).not.toMatch(/\bactive\??:/);
  });

  it('the deactivate / reactivate / soft-delete client calls and hooks are gone', () => {
    const api = code('lib/api/carriers.ts');
    expect(api).not.toMatch(/deactivate|reactivate|function deleteCarrier\b/);
    expect(api).toMatch(/\/carriers\/\$\{id\}\/archive/);
    expect(api).toMatch(/\/carriers\/\$\{id\}\/restore/);
    const hooks = code('lib/hooks/useCarriers.ts');
    expect(hooks).not.toMatch(/useDeactivateCarrier|useReactivateCarrier|useDeleteCarrier\b|useHardDeleteCarrier/);
  });

  it('the fleet keeps its own «Aktywny» / «Wyłącz»', () => {
    for (const file of [
      'app/(employee)/employee/vehicles/VehicleFormDialog.tsx',
      'app/(employee)/employee/trailers/TrailerFormDialog.tsx',
      'app/(employee)/employee/drivers/DriverFormDialog.tsx',
    ]) {
      expect(code(file), file).toMatch(/ActiveStatusRow/);
    }
  });
});

describe('§19.17.1 — the carriers list', () => {
  const src = code(LIST);

  it('«Robocze / Archiwum» tabs driven by `?view=` (router.replace), the archive list its own query', () => {
    expect(src).toMatch(/<Tabs value=\{listView\} onValueChange=\{switchView\}>/);
    expect(src).toMatch(/aria-label=\{t\('view\.ariaLabel'\)\}/);
    expect(src).toMatch(/carriersViewFromParam\(searchParams\.get\(CARRIERS_VIEW_PARAM\)\)/);
    expect(src).toMatch(/router\.replace\(carriersViewHref\(/);
    expect(src).toMatch(/useArchivedCarriers\(/);
    expect(src).toMatch(/\{ enabled: isArchive \}/);
    expect(src).toMatch(/\{ enabled: !isArchive \}/);
  });

  it('row menus gated by the rights; archived rows open the card page', () => {
    expect(src).toMatch(/useCan\('carriers\.archive'\)/);
    expect(src).toMatch(/useCan\('carriers\.delete'\)/);
    expect(src).toMatch(/if \(canArchive\) \{\s*actions\.push\(\{\s*key: 'archive'/);
    expect(src).toMatch(/if \(canArchive\) \{\s*actions\.push\(\{\s*key: 'restore'/);
    expect(src.match(/if \(canHardDelete\) \{\s*actions\.push\(\{\s*key: 'delete'/g)).toHaveLength(2);
    expect(src).toMatch(/onRowClick=\{openArchivedCard\}/);
    expect(src).toMatch(/router\.push\(carrierCardHref\(row\.login, row\.id\)\)/);
  });

  it('the archive empty state has no action; the onboarding filter is «Robocze» only', () => {
    expect(src).toMatch(
      /<EmptyState\s+icon=\{Archive\}\s+title=\{t\('archive\.empty\.title'\)\}\s+message=\{t\('archive\.empty\.message'\)\}\s+\/>/,
    );
    expect(src).toMatch(/\{!isArchive && \(\s*<SearchSelect\s+id="carriers-onboarding-filter"/);
  });

  it('hosts <CarrierArchiveDialogs> instead of a toast for the 409s (D6)', () => {
    expect(src).toMatch(/<CarrierArchiveDialogs request=\{lifecycle\}/);
    expect(src).not.toMatch(/ConfirmDeleteWithReasonDialog|toast\.error\(err\.message\)/);
  });
});

describe('§19.17.7 — create with the login of an archived carrier', () => {
  it('sets the error on «Login» (focus) with the text by the right, plus the usual toast', () => {
    const src = code(FORM);
    expect(src).toMatch(/if \(!isEdit && isCarrierLoginArchived\(err\)\) \{/);
    expect(src).toMatch(
      /form\.setError\(\s*'login',\s*\{ type: 'server', message: t\(loginArchivedMessageKey\(canDeleteCarrier\)\) \},\s*\{ shouldFocus: true \},\s*\)/,
    );
    expect(src).toMatch(/const canDeleteCarrier = useCan\('carriers\.delete'\)/);
  });
});

describe('§19.17.5 — the card page', () => {
  it('`?id=` reads the carrier by id and renders the archived view for an archived one', () => {
    const src = code(CARD_PAGE);
    expect(src).toMatch(/const cardQ = useCarrierCard\(idParam\)/);
    expect(src).toMatch(/mode === 'archived' && cardQ\.data/);
    expect(src).toMatch(/<ArchivedCarrierDetailView carrier=\{cardQ\.data\} \/>/);
  });

  it('the archived view: neutral stripe, badge, rights-gated actions, no edit / pending / documents', () => {
    const src = code(ARCHIVED_CARD);
    expect(src).toMatch(/border-l-border/);
    expect(src).not.toMatch(/border-l-brand|opacity-/);
    expect(src).toMatch(/<CarrierArchivedBadge \/>/);
    expect(src).toMatch(/useCan\('carriers\.archive'\)/);
    expect(src).toMatch(/useCan\('carriers\.delete'\)/);
    expect(src).toMatch(/useCan\('claims\.read'\)/);
    expect(src).not.toMatch(/PendingDataBadge|PendingCount|useFleetEditRelay|onEdit|CarrierDocumentsTab|CarrierPorozumieniaTab/);
    expect(src).toMatch(/router\.replace\(carrierCardHref\(carrier\.login\)\)/);
    expect(src).toMatch(/router\.replace\(CARRIERS_ARCHIVE_HREF\)/);
    // The fleet rows are not clickable — no row click on the three tables.
    expect(src.match(/<DataTable[\s\S]*?\/>/g)?.every((t) => !t.includes('onRowClick'))).toBe(true);
  });
});

describe('§19.17.6 — the «Archiwum» badge next to the carrier of a wniosek / wyjazd', () => {
  it.each([
    'components/claims/ClaimsTable.tsx',
    'components/claims/ClaimModal.tsx',
    'components/delegations/DelegationsTable.tsx',
    'components/delegations/OperationalDelegationsTable.tsx',
    'components/delegations/DelegationDetailModal.tsx',
  ])('%s', (file) => {
    const src = code(file);
    expect(src).toMatch(/carrierArchived/);
    expect(src).toMatch(/<CarrierArchivedBadge/);
  });

  it('the archived card turns it off on its own wyjazdy', () => {
    expect(code(ARCHIVED_CARD)).toMatch(/hideCarrierArchived/);
  });
});

describe('§19.17.2 — «Pokaż wyjazd» target', () => {
  it('/employee/opieka/delegations opens `?open={id}`', () => {
    const src = code('app/(employee)/employee/opieka/delegations/OpiekunDelegationsView.tsx');
    expect(src).toMatch(/useOpenDelegationParam\(/);
    expect(src).toMatch(/detail=\{detail\}\s+onDetailChange=\{onDetailChange\}/);
  });
});
