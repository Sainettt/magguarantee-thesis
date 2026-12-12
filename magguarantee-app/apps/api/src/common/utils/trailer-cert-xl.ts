// «Certyfikat XL» naczepy on the api side (owner decisions 2026-11-23; shared
// `domain/trailer-cert-xl`, docs/14 §19.15).
//
// Decision (e): a NEW `cert_xl` file that becomes approved turns the trailer
// «Jest, nieważny» → «Jest, ważny» (only when `certXl` is true — never flips
// `certXl`). Three paths do it, each in the transaction that approves / stores
// the file: the verification queue approve, a staff upload from the carrier
// «Dokumenty» tab, a trailer PATCH that adds a file as staff (unless the PATCH
// itself sends `certXlValid`). This helper is the common audit note.

import { AuditContext } from '../audit';

/**
 * Notes on the active audit row that the request turned `certXlValid` of
 * `trailerId` from `false` to `true` (`metadata.certXlMarkedValid`). The audit
 * row of the approve / upload / PATCH then explains a trailer change the
 * request body never named. No-op outside an audit context.
 */
export function auditCertXlMarkedValid(trailerId: string): void {
  AuditContext.setMetadata({
    certXlMarkedValid: { trailerId, certXlValid: { before: false, after: true } },
  });
}
