import type { Scope } from '@n8n/permissions';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useInstancePolicy } from './useInstancePolicy';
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

const setup = (scopes: Scope[] = ['nodeTypePolicy:manage', 'credentialTypePolicy:manage']) => {
	useSettingsStore().isModuleActive = vi.fn(() => true);
	useRBACStore().setGlobalScopes(scopes);
	vi.spyOn(useTypeAvailabilityPoliciesStore(), 'reload').mockResolvedValue();
	return useInstancePolicy();
};

describe('useInstancePolicy', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.fetchInstancePolicy.mockResolvedValue(policy(1));
		mocks.fetchInstanceAccess.mockResolvedValue({
			scopeId: 'scope-1',
			version: 1,
			defaultAction: 'allow',
			types: [],
		});
	});

	it('loads both kinds for a user with both policy scopes', async () => {
		const instancePolicy = setup();

		await instancePolicy.load();

		expect(mocks.fetchInstancePolicy).toHaveBeenCalledWith(expect.anything(), 'node');
		expect(mocks.fetchInstancePolicy).toHaveBeenCalledWith(expect.anything(), 'credential');
	});

	it('does not request the credential policy for a user with only the node scope', async () => {
		const instancePolicy = setup(['nodeTypePolicy:manage']);

		await instancePolicy.load();

		expect(mocks.fetchInstancePolicy).toHaveBeenCalledTimes(1);
		expect(mocks.fetchInstancePolicy).toHaveBeenCalledWith(expect.anything(), 'node');
	});

	it('shows an error when the policy fails to load', async () => {
		const error = new Error('Network');
		mocks.fetchInstancePolicy.mockRejectedValue(error);
		const instancePolicy = setup(['nodeTypePolicy:manage']);

		await instancePolicy.load();

		expect(mocks.showError).toHaveBeenCalledWith(error, 'Could not load the policy');
	});

	it('shows an access error, not a policy error, when only the access fails to load', async () => {
		const instancePolicy = setup(['nodeTypePolicy:manage']);
		mocks.fetchInstanceAccess.mockRejectedValue(new Error('offline'));

		await instancePolicy.load();

		expect(mocks.showError).toHaveBeenCalledTimes(1);
		expect(mocks.showError).toHaveBeenCalledWith(
			new Error('offline'),
			'Could not load the access of the types',
		);
	});

	it('shows the policy error and the access error when one kind fails each way', async () => {
		const instancePolicy = setup();
		const policyError = new Error('Network');
		const accessError = new Error('offline');
		mocks.fetchInstancePolicy.mockImplementation(async (_context: unknown, kind: string) =>
			kind === 'node' ? await Promise.reject(policyError) : policy(1),
		);
		mocks.fetchInstanceAccess.mockRejectedValue(accessError);

		await instancePolicy.load();

		expect(mocks.showError).toHaveBeenCalledWith(policyError, 'Could not load the policy');
		expect(mocks.showError).toHaveBeenCalledWith(
			accessError,
			'Could not load the access of the types',
		);
	});
});
