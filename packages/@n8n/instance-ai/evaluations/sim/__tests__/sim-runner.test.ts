import { faultPlan } from '../sim-runner';

describe('faultPlan', () => {
	it('answers 401 for the whole run when access is revoked, whatever count is stored', () => {
		expect(faultPlan({ type: 'revoke_tokens', count: 1 })).toEqual({ status: 401, count: 1000 });
	});

	it('keeps a rate limit and a 5xx code, and always fails one call or more', () => {
		expect(faultPlan({ type: 'force_429', count: 2 })).toEqual({ status: 429, count: 2 });
		expect(faultPlan({ type: 'force_status', code: 502 })).toEqual({ status: 502, count: 1 });
		expect(faultPlan({ type: 'force_status', code: 404, count: 0 })).toEqual({
			status: 503,
			count: 1,
		});
	});
});
