// The docs/03 «Каталог прав (генерируется)» table, rendered from the catalog
// (docs/25 §3 B1, risk R5 — the doc cannot drift from the code again).
//
// NOT exported from the package barrel: the descriptions are documentation,
// not runtime data, and must not ride along into the web / edge bundles.
// Consumers: `scripts/print-permission-matrix.ts` (`npm run authz:matrix`) and
// `tests/permissions.test.ts`, which asserts that the block between
// `<!-- authz:matrix:start -->` and `<!-- authz:matrix:end -->` in
// docs/03-roles.md equals `renderPermissionMatrix()`.
//
// Changing a description or an assignment? Regenerate and paste:
//   npm run -s authz:matrix -w @magguarantee/shared

import { LIDER_PERMISSIONS, PERMISSIONS, permissionsFor, type Permission } from './permissions';
import type { Role } from './schemas/auth';
import { RoleSchema } from './schemas/common';

/** «Покрывает» column — routes (no `api/v1` prefix) and service checks. */
export const PERMISSION_DESCRIPTIONS: Readonly<Record<Permission, string>> = {
  'claims.read':
    '`GET /claims`, `GET /claims/summary`, `GET /claims/:nrZgl` (scope: przewoznik — свои). opiekun не видит wnioski ни в каком виде (решение 2026-10-22)',
  'claims.submit':
    '`POST /claims`, `POST /claims/preview`, `POST /claims/:nrZgl/reklamacja`; вместе с `claims.verify` — `POST /claims/:nrZgl/preview`',
  'claims.verify':
    '`PATCH /claims/:nrZgl`, `PATCH /claims/:nrZgl/verification`, `POST /claims/:nrZgl/recalc-limits` (+ `GET …/preview`), скриншот przełożonego (`POST /claims/:nrZgl/authorization-confirmation`, download); вместе с `claims.submit` — `POST /claims/:nrZgl/preview`',
  'claims.verify_pending_authorization':
    'сервис: повторная верификация в `OCZEKUJE_NA_AUTORYZACJE` (иначе 422 `CLAIM_VERIFY_ADMIN_ONLY`)',
  'dashboard.read': '`GET /diagnostics/dashboard`',
  'carriers.read':
    '`GET /carriers` (`?archived=true` — архив, docs/39), `GET /carriers/:id` (и архивного перевозчика — карточка только для чтения)',
  'carriers.read_own':
    '`GET /carriers/me` — «Moja firma» ([docs/42](42-carrier-panel-review-plan.md) этап 2, docs/14 §27.12): свой перевозчик по сессии, узкий DTO. Только przewoznik по роли, точечно не выдаётся',
  'carriers.write':
    '`POST /carriers`, `PATCH /carriers/:id`, `POST /carriers/:id/{deactivate,reactivate,reset-password}`; вместе с `fleet.write` (любое из двух) — `GET /data-fill-mode` (docs/37)',
  'carriers.archive':
    '`POST /carriers/:id/archive`, `POST /carriers/:id/restore` — архив перевозчика вместе с флотой ([docs/39](39-carrier-archive-plan.md) §4.2–4.6; scope: opiekun — свои, `@OpiekunOwns`). Точечно не выдаётся',
  'carriers.delete':
    '`DELETE /carriers/:id` (до этапа 4 docs/39 — то же, что `POST /carriers/:id/archive`), `DELETE /carriers/:id/hard`',
  'carrier_documents.read':
    '`GET /carriers/:id/attachments`, `GET …/:attachmentId/download`, `GET /carriers/:id/documents/overview`. Перевозчику — только точечно (B6)',
  'carrier_documents.add':
    '`POST /carriers/:id/attachments`, `POST /carriers/:id/{vehicles,trailers,drivers}/:entityId/attachments`. Перевозчику — только точечно (B6)',
  'carrier_documents.delete':
    '`DELETE /carriers/:id/attachments/:attachmentId`, `DELETE /vehicles/:id/attachments/:attachmentId`, `DELETE /trailers/:id/attachments/:attachmentId`, `DELETE /drivers/:id/attachments/:attachmentId`; сервис: поле `removeAttachmentIds` в `PATCH /vehicles/:id`, `PATCH /trailers/:id`, `PATCH /drivers/:id` (без права — 403 `ATTACHMENT_REMOVE_FORBIDDEN`). admin и opiekun (scope: свои перевозчики, `@OpiekunOwns`), точечно не выдаётся (решение 2026-11-12, отменяет admin-only от 2026-11-04)',
  'carrier_documents.verify':
    '`GET /document-verification`, `GET /document-verification/count`, `GET /document-verification/:kind/:attachmentId/download`, `POST /document-verification/:kind/:attachmentId/{approve,reject}` (scope: все перевозчики). Точечно не выдаётся',
  'carrier_documents.edit_expiry':
    '`PATCH /carriers/:id/attachments/:attachmentId`, `PATCH /vehicles/:id/attachments/:attachmentId`, `PATCH /trailers/:id/attachments/:attachmentId`, `PATCH /drivers/:id/attachments/:attachmentId` (`{ expiresAt }`) — правка срока уже загруженного файла; только admin, точечно не выдаётся (решение 2026-11-03)',
  'vehicles.read': '`GET /vehicles`, `GET /vehicles/:id`, вложения (список, download)',
  'vehicles.rates.read':
    'сервис: четыре ставки в карточке авто и в блоке «Stawki» модалки выезда (скрыты от dyspozytor; eksport и weryfikator видят их только в модалке выезда)',
  'vehicles.fuel_card.read': 'сервис: номер и PIN топливной карты в карточке авто',
  'vehicles.planner_transfer.request':
    '`POST /vehicles/:id/planner-transfers`, `POST /vehicles/:id/planner-resignation` (просьба планисты снять его с машины, 2026-11-17), `POST /planner-transfers/:id/cancel`; вместе с `.decide` — `GET /planner-transfers`, `GET /lookups/planisci/transfer-targets`. Сервис: planista — только текущий планиста машины (rezygnację подаёт только он сам, остальным 403 `PLANNER_RESIGNATION_FORBIDDEN`), cancel — только автор',
  'vehicles.planner_transfer.decide':
    '`POST /planner-transfers/:id/{approve,reject}` (заявки обоих видов; одобрение rezygnacji, 2026-11-17, снимает планисту), `POST /vehicles/:id/planner/unassign` (снять планисту, 2026-11-13); вместе с `.request` — `GET /planner-transfers`, `GET /lookups/planisci/transfer-targets`. Сервис: решение — лидер **этого** `fromPlanner`, не автор и не получатель; снятие — лидер **текущего** планисты машины',
  'vehicles.planner_history.read':
    '`GET /vehicles/:id/planner-history` (сервис: opiekun — свой перевозчик, planista — текущий планиста или его лидер)',
  'drivers.read': '`GET /drivers`, `GET /drivers/:id`, вложения (список, download)',
  'trailers.read': '`GET /trailers`, `GET /trailers/:id`, вложения (список, download)',
  'fleet.write':
    'создание, правка, деактивация / реактивация и soft-delete vehicles, drivers, trailers (удаление их вложений — `carrier_documents.delete`, с 2026-11-04); вместе с `carriers.write` (любое из двух) — `GET /data-fill-mode` (docs/37)',
  'fleet.hard_delete': '`DELETE /drivers/:id/hard`, `DELETE /trailers/:id/hard` (у vehicles hard-delete выведен из API)',
  'fleet.carrier_fields.write':
    '`PATCH /carriers/:id/trailers/:trailerId/carrier-fields` (маты прицепа, docs/38; scope: przewoznik — свои, `@CarrierOwns`); сервис: ключи `CARRIER_OWNED_FIELDS` в `POST` / `PATCH /trailers` (без права — 403 `CARRIER_OWNED_FIELD_FORBIDDEN`). admin и przewoznik по роли, opiekun — нет, точечно не выдаётся',
  'gps.read':
    '`GET /integrations/gps/positions`, `GET /integrations/gps/positions/:vehicleId`, `GET /integrations/gps/trips/:vehicleId`',
  'gps.refresh': '`POST /integrations/gps/refresh`',
  'gps_devices.read':
    '`GET /gps-devices` — реестр «Urządzenia GPS»: все устройства, без скоупа по перевозчикам (собственность myfloat, docs/31 §6). Точечно не выдаётся',
  'gps_devices.manage':
    '`POST /gps-devices`, `PATCH /gps-devices/:id` (ID и заметка; номер — `gps_devices.rename`), `POST /gps-devices/:id/{mount,unmount,serwis,wolny}`, `DELETE /gps-devices/:id`, `GET /gps-devices/mountable-vehicles` (docs/31 §6). Привязка номера из формы машины — `fleet.write`. Точечно не выдаётся',
  'gps_devices.rename':
    'сервис: поле `number` в `PATCH /gps-devices/:id` — смена номера устройства (без права — 403 `GPS_DEVICE_RENAME_FORBIDDEN`). Только admin, точечно не выдаётся (решение 2026-11-06)',
  'delegations.read': '`GET /delegations`, `GET /delegations/:id`',
  'delegations.create': '`POST /delegations`, `GET /delegations/eligibility`',
  'delegations.cancel': '`POST /delegations/:id/cancel` (свой / любой активный — scope)',
  'delegations.mark_ready': '`POST /delegations/:id/ready`',
  'delegations.transit': '`POST /delegations/:id/in-transit`, `POST /delegations/:id/returned`',
  'delegations.restore':
    '`POST /delegations/:id/restore` — «Przywróć»: автоотменённый (`auto_stale`) выезд обратно в `zgloszony` (docs/33 §4.2). Точечно не выдаётся (docs/33, 2026-11-06)',
  'km.read':
    '`GET /vehicles/km-report` (scope: planista — свои машины, лидер тоже только свои — 2026-11-17), `GET /vehicles/:id/daily-km`; перевозчику — без классификации «poniżej progu» (docs/31)',
  'km.verify':
    '`GET /vehicles/km-board`, `PUT /vehicles/:id/daily-km`, `DELETE /vehicles/:id/daily-km`, `POST /vehicles/daily-km/import/preview`, `POST /vehicles/daily-km/import` — импорт отчёта Frame (docs/34)',
  'km.explain':
    '`PUT /vehicles/:id/daily-km/:date/explanation` — объяснение дня ниже порога (сервис: planista — только текущий планиста машины, лидер тоже (2026-11-17), admin — любая машина; иначе 403 `DAILY_KM_EXPLAIN_FORBIDDEN`). Точечно не выдаётся (docs/31, 2026-11-04)',
  'panel.opiekun':
    '`GET /fleet/opiekun`, `GET /opiekun/carriers`, `GET /opiekun/kontrola` (docs/31), `GET /alerts`, `GET /guarantee-compliance`, `GET /guarantee-episodes`',
  'panel.planista': '`GET /fleet/planista`',
  'panel.dyspozytor': '`GET /fleet/dyspozytor`',
  'panel.carrier': '`GET /fleet/my`, `GET /guarantee-compliance/me`, `GET /guarantee-episodes/me`',
  'lookups.staff': '`GET /lookups/{dyspozytor,opiekuni,planisci,teams}`',
  'lookups.carriers': '`GET /lookups/carriers`',
  'integrations.external':
    '`POST /integrations/vies/check`, `POST /integrations/whitelist/{check,search}` (info-car удалён 2026-10-22)',
  'bugbot.submit_idea':
    'сервис: `GET /integrations/bugbot/handoff?kind=idea`. Сам эндпоинт — любой залогиненный (`kind=bug` открыт всем)',
  'live.subscribe':
    '`GET /live/stream` — живые обновления (SSE, docs/35 §4.1): все роли сотрудников. Перевозчику не выдаётся ни по роли, ни точечно',
  'push.subscribe':
    '`GET /push/config`, `POST /push/subscriptions`, `POST /push/test` — Web Push (docs/35 §4.4): eksport — новый выезд, weryfikator — выезд `gotowy`; отправитель перепроверяет право получателя при отправке. `DELETE /push/subscriptions` — любой залогиненный. Точечно не выдаётся',
  'users.manage': '`/users*`, `GET /lookups/users`, `GET /lookups/planisci/liders`',
  'sso.manage': '`/sso/*`',
  'teams.manage': '`/teams*`',
  'trailer_types.manage':
    'запись `/trailer-types*` (create, patch, deactivate, hard); `GET /trailer-types` — любой залогиненный',
  'limits.manage':
    '`GET /limits`, `PUT /limits/:isoWeek`, `POST /limits/bulk`, `GET` / `PUT /settings/kontrola` (progi Kontroli, docs/31), `GET` / `PUT /settings/data-fill-mode` (tryb uzupełniania danych, docs/37)',
  'audit.read': '`GET /audit`',
  'diagnostics.manage': '`GET /diagnostics/{db,mails,claims}`, `POST /diagnostics/mails/:jobId/resend`',
};

const GRANTED = '✅';
const LIDER_ROW_LABEL = '↳ + lider';

/**
 * The catalog as a GitHub-flavoured markdown table: one row per permission ×
 * the eight roles (by role, no leader flag) + «Покрывает». Under a permission
 * that some leader variant adds, a `↳ + lider` sub-row marks those roles —
 * and only there (docs/28 §5). Ends without a trailing newline.
 */
export function renderPermissionMatrix(): string {
  const roles: readonly Role[] = RoleSchema.options;
  const header = ['Permission', ...roles, 'Покрывает'];
  const align = ['---', ...roles.map(() => ':-:'), '---'];
  const rows: string[][] = [header, align];

  for (const permission of PERMISSIONS) {
    rows.push([
      `\`${permission}\``,
      ...roles.map((role) => (permissionsFor(role, false).includes(permission) ? GRANTED : '')),
      PERMISSION_DESCRIPTIONS[permission],
    ]);
    const viaLider = roles.filter((role) => addedByLider(role, permission));
    if (viaLider.length > 0) {
      rows.push([
        LIDER_ROW_LABEL,
        ...roles.map((role) => (viaLider.includes(role) ? GRANTED : '')),
        viaLider.map((role) => `\`LIDER_PERMISSIONS.${role}\``).join(', '),
      ]);
    }
  }

  return rows.map((cells) => `| ${cells.map(escapeCell).join(' | ')} |`).join('\n');
}

/** The leader flag grants `permission` to `role` and the role alone does not. */
function addedByLider(role: Role, permission: Permission): boolean {
  if (!Object.prototype.hasOwnProperty.call(LIDER_PERMISSIONS, role)) return false;
  return (
    permissionsFor(role, true).includes(permission) &&
    !permissionsFor(role, false).includes(permission)
  );
}

/** A literal `|` would split the cell — GFM needs it escaped even inside code spans. */
function escapeCell(cell: string): string {
  return cell.replace(/\|/g, '\\|');
}
