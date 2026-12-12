// Order of the global guards (docs/15-auth-strategy.md §«Цепочка guard'ов»,
// docs/35 §3.3 п. 25). The rate limit keys on `req.user.sub`, so it must run
// after JwtAuthGuard; the authorization gate stays last.

import { GLOBAL_GUARDS } from './app.guards';
import { UserOrIpThrottlerGuard } from './common/throttling/user-or-ip-throttler.guard';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from './modules/auth/guards/permissions.guard';

describe('GLOBAL_GUARDS', () => {
  it('runs JwtAuthGuard → UserOrIpThrottlerGuard → PermissionsGuard', () => {
    expect(GLOBAL_GUARDS).toEqual([JwtAuthGuard, UserOrIpThrottlerGuard, PermissionsGuard]);
  });
});
