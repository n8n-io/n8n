import type { OperationContext, User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { createRunOperationContext, getRunOperationContext } from '../run-operation-context';

describe('createRunOperationContext', () => {
	it('keeps the base ctx and adds the person who asked', () => {
		const security = { subject: { id: 'agent-1', type: 'service' }, authMethod: 'api-key' };
		const base = { security } as unknown as OperationContext;
		const user = mock<User>({ id: 'user-1', kind: 'person' });

		const ctx = createRunOperationContext(user, base);

		expect(ctx.requester).toMatchObject({ id: 'user-1', type: 'person' });
		expect(ctx.security).toBe(security);
		expect(base.requester).toBeUndefined();
	});

	it('returns the base ctx when the run has no known person', () => {
		const base = {};

		expect(createRunOperationContext(undefined, base)).toBe(base);
	});
});

describe('getRunOperationContext', () => {
	it('returns the object that the host passed to the run', () => {
		const ctx = { requester: { id: 'user-1', type: 'person' } };

		expect(getRunOperationContext(ctx)).toBe(ctx);
	});

	it.each([undefined, null, 'ctx', 1])('returns an empty ctx for %j', (value) => {
		expect(getRunOperationContext(value)).toEqual({});
	});
});
