/**
 * Driver `firstname.lastname` slug — the implementation moved to shared
 * (`packages/shared/src/domain/login-slug.ts`, docs/36 decision 15) so the
 * carrier import builds the same slug as `POST /drivers`. Re-exported here so
 * api imports stay unchanged. Collision handling (`-2`, `-3`, …) lives in the
 * repository layer, not here.
 */
export { buildLoginSlug } from '@magguarantee/shared';
