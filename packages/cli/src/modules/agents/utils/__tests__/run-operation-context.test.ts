import type { OperationContext, User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { Principal } from '@n8n/permissions';

import {
	agentRunAccountId,
	createRunOperationContext,
	getRunOperationContext,
	withAgentAccount,
} from '../run-operation-context';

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

describe('withAgentAccount', () => {
	it('names the agent account as the subject and keeps the person who asked', () => {
		const requester = { id: 'user-1', type: 'person' } as unknown as Principal;
		const agentAccount = { id: 'account-1', type: 'service' } as unknown as Principal;
		const base: OperationContext = { requester };

		const ctx = withAgentAccount(base, agentAccount);

		expect(ctx).toEqual({
			requester,
			security: { subject: agentAccount, authMethod: 'agent-run' },
		});
		expect(ctx.security?.actor).toBeUndefined();
		expect(base.security).toBeUndefined();
	});

	it('names the delegating agent account as the actor', () => {
		const parentAccount = { id: 'account-1', type: 'service' } as unknown as Principal;
		const childAccount = { id: 'account-2', type: 'service' } as unknown as Principal;
		const parentCtx = withAgentAccount({}, parentAccount);

		const ctx = withAgentAccount(parentCtx, childAccount, parentCtx.security?.subject);

		expect(ctx.security).toEqual({
			subject: childAccount,
			actor: parentAccount,
			authMethod: 'agent-run',
		});
		expect(agentRunAccountId(ctx)).toBe('account-2');
	});
});

describe('agentRunAccountId', () => {
	it('returns no account for a run that does not act as an agent', () => {
		const security = { subject: { id: 'user-1', type: 'person' }, authMethod: 'session' };

		expect(agentRunAccountId({})).toBeUndefined();
		expect(agentRunAccountId({ security } as unknown as OperationContext)).toBeUndefined();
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
