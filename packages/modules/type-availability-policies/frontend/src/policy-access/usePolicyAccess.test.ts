import { ResponseError } from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { usePolicyAccess } from './usePolicyAccess';
import { useInstancePolicyStore } from '../instance-policy/instance-policy.store';
import type { InstancePolicy } from '../type-availability-policies.api';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';

const mocks = vi.hoisted(() => ({
	fetchInstancePolicy: vi.fn(),
	fetchInstanceAccess: vi.fn(),
	setInstanceTypeAccess: vi.fn(),
	showError: vi.fn(),
	showMessage: vi.fn(),
}));

vi.mock('../type-availability-policies.api', () => ({
	fetchInstancePolicy: mocks.fetchInstancePolicy,
	fetchInstanceAccess: mocks.fetchInstanceAccess,
	setInstanceTypeAccess: mocks.setInstanceTypeAccess,
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mocks.showError, showMessage: mocks.showMessage }),
}));

const policy = (version: number): InstancePolicy<'node'> => ({
	scopeId: 'scope-1',
	rules: [],
	defaultAction: 'allow',
	version,
	warnings: [],
});

const access = (version: number) => ({
	scopeId: 'scope-1',
	version,
	defaultAction: 'allow' as const,
	types: [],
});

const written = (version: number) => ({
	...policy(version),
	warnings: [],
	access: access(version),
});

const setup = () => {
	useSettingsStore().isModuleActive = vi.fn(() => true);
	useRBACStore().setGlobalScopes(['nodeTypePolicy:manage']);
	vi.spyOn(useTypeAvailabilityPoliciesStore(), 'reload').mockResolvedValue();
	const store = useInstancePolicyStore();
	return { store, ...usePolicyAccess(store, ['node']) };
};

describe('usePolicyAccess', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.fetchInstancePolicy.mockResolvedValue(policy(1));
		mocks.fetchInstanceAccess.mockResolvedValue(access(1));
	});

	it('reads the access again and shows an error when it still fails', async () => {
		const { load, loadAccess } = setup();
		mocks.fetchInstanceAccess.mockRejectedValue(new Error('offline'));
		await load();
		mocks.showError.mockClear();

		await loadAccess();

		expect(mocks.fetchInstanceAccess).toHaveBeenCalledTimes(2);
		expect(mocks.showError).toHaveBeenCalledWith(
			new Error('offline'),
			'Could not load the access of the types',
		);
	});

	it('says that the policy changed when it changed after the load', async () => {
		const { store, load, setAccessMany } = setup();
		await load();
		mocks.setInstanceTypeAccess.mockRejectedValue(
			new ResponseError('Policy scope has changed', { httpStatusCode: 409 }),
		);
		mocks.fetchInstancePolicy.mockResolvedValue(policy(2));

		const result = await setAccessMany('node', ['a'], 'deny');

		expect(result.status).toBe('changed');
		expect(mocks.showMessage).toHaveBeenCalledWith(
			expect.objectContaining({ type: 'warning', title: 'The policy changed' }),
		);
		expect(store.policies.node?.version).toBe(2);
	});

	it('says once that the policy changed when several saves were queued', async () => {
		const { load, setAccessMany } = setup();
		await load();
		mocks.setInstanceTypeAccess.mockRejectedValue(
			new ResponseError('Policy scope has changed', { httpStatusCode: 409 }),
		);
		mocks.fetchInstancePolicy.mockResolvedValue(policy(2));

		await Promise.all([setAccessMany('node', ['a'], 'deny'), setAccessMany('node', ['a'], 'deny')]);

		expect(mocks.showMessage).toHaveBeenCalledTimes(1);
		expect(mocks.showError).not.toHaveBeenCalled();
	});

	it('explains a policy that the page cannot edit, without the server message', async () => {
		const { load, setAccessMany } = setup();
		await load();
		mocks.setInstanceTypeAccess.mockRejectedValue(
			new ResponseError('Cannot replace the policy of a scope with 2 attached documents', {
				httpStatusCode: 409,
			}),
		);

		const result = await setAccessMany('node', ['a'], 'deny');

		expect(result.status).toBe('notEditable');
		expect(mocks.showMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				type: 'error',
				title: 'Could not save the policy',
				message:
					'This page cannot change this policy, because it uses several policy documents or a document that other scopes share. Use the API to change it.',
			}),
		);
		expect(mocks.showError).not.toHaveBeenCalled();
	});

	it('explains a policy that the page cannot edit only once', async () => {
		const { store, load, setAccessMany } = setup();
		await load();
		mocks.setInstanceTypeAccess.mockRejectedValue(
			new ResponseError('Cannot replace the policy', { httpStatusCode: 409 }),
		);

		await Promise.all([setAccessMany('node', ['a'], 'deny'), setAccessMany('node', ['a'], 'deny')]);
		await setAccessMany('node', ['a'], 'deny');

		expect(mocks.showMessage).toHaveBeenCalledTimes(1);
		expect(store.notEditable.node).toBe(true);
	});

	it('shows an error when a save fails', async () => {
		const error = new ResponseError('Invalid rule', { httpStatusCode: 400 });
		const { load, setAccessMany } = setup();
		await load();
		mocks.setInstanceTypeAccess.mockRejectedValue(error);

		await setAccessMany('node', ['a'], 'deny');

		expect(mocks.showError).toHaveBeenCalledWith(error, 'Could not save the policy');
		expect(mocks.showMessage).not.toHaveBeenCalled();
	});

	it('shows nothing after a successful save', async () => {
		const { load, setAccessMany } = setup();
		await load();
		mocks.setInstanceTypeAccess.mockResolvedValue(written(2));

		await setAccessMany('node', ['a'], 'deny');

		expect(mocks.showError).not.toHaveBeenCalled();
		expect(mocks.showMessage).not.toHaveBeenCalled();
	});

	describe('setAccessMany', () => {
		it('sends the access of each type in one write, with the loaded version', async () => {
			mocks.setInstanceTypeAccess.mockResolvedValue(written(2));
			const { load, setAccessMany } = setup();
			await load();

			await setAccessMany('node', ['a', 'b'], 'deny');

			expect(mocks.setInstanceTypeAccess).toHaveBeenCalledTimes(1);
			expect(mocks.setInstanceTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				{
					changes: [
						{ type: 'a', access: 'deny' },
						{ type: 'b', access: 'deny' },
					],
					version: 1,
				},
				{ includeUninstalledCommunityTypes: true },
			);
		});
	});

	it('uses the access that a save returns and does not read it again', async () => {
		const { store, load, setAccessMany } = setup();
		await load();
		mocks.setInstanceTypeAccess.mockResolvedValue(written(2));
		mocks.fetchInstanceAccess.mockRejectedValue(new Error('offline'));

		const result = await setAccessMany('node', ['a'], 'deny');

		expect(result.status).toBe('saved');
		expect(store.typeAccess.node?.version).toBe(2);
		expect(mocks.fetchInstanceAccess).toHaveBeenCalledTimes(1);
		expect(mocks.showError).not.toHaveBeenCalled();
	});

	it('shows an error when the policy changed and the access of the new policy cannot be read', async () => {
		const { load, setAccessMany } = setup();
		await load();
		mocks.setInstanceTypeAccess.mockRejectedValue(
			new ResponseError('Policy scope has changed', { httpStatusCode: 409 }),
		);
		mocks.fetchInstancePolicy.mockResolvedValue(policy(2));
		mocks.fetchInstanceAccess.mockRejectedValue(new Error('offline'));

		const result = await setAccessMany('node', ['a'], 'deny');

		expect(result).toEqual({ status: 'changed', accessError: new Error('offline') });
		expect(mocks.showError).toHaveBeenCalledWith(
			new Error('offline'),
			'Could not load the access of the types',
		);
	});
});
