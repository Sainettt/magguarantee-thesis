// The inner container of the shared <Header> (docs/14 §27.3, docs/42 stage 4).
// `default` is the header every internal shell has always had (`max-w-7xl`) —
// RoleShell and EmployeeShell pass nothing and keep it byte for byte. `wide`
// is the carrier portal's one width (`max-w-screen-2xl`, the same gutters as
// <CarrierTabs> and <CarrierPage>), passed only by <CarrierShell>, so the logo,
// the tabs and every page start on one left edge.
//
// Framework-free, so `headerWidth.test.ts` pins both strings.

export type HeaderWidth = 'default' | 'wide';

export const HEADER_CONTAINER_CLASS: Record<HeaderWidth, string> = {
  default: 'mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4',
  wide: 'mx-auto max-w-screen-2xl px-4 sm:px-6 lg:px-10 xl:px-12 h-16 flex items-center justify-between gap-4',
};
