import type {
	CredentialTypeUsageResponse,
	InstanceTypeAccessResponse,
	TypeProjectPoliciesResponse,
} from '@n8n/api-types';
import type { Scope } from '@n8n/permissions';
import {
	createComponentRenderer,
	waitAllPromises as flushPromises,
} from '@n8n/frontend-test-utils';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { ResponseError } from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createTestingPinia } from '@pinia/testing';
import { getActivePinia } from 'pinia';
import userEvent from '@testing-library/user-event';
import { waitFor, within } from '@testing-library/vue';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import CredentialTypesTab from './CredentialTypesTab.vue';
import { useInstancePolicyStore } from './instance-policy.store';
import type { InstancePolicy } from '../type-availability-policies.api';
import { findPopupItem, MENU_ITEM, popupLabels } from '../__tests__/popups';
import { FINANCE } from '../__tests__/projects';
import { accessFilter, policyTableCells, rowCheckbox } from '../__tests__/table';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';
import { setProjectPoliciesFlag } from '../__tests__/projectPoliciesFlag';

const mocks = vi.hoisted(() => ({
	fetchInstancePolicy: vi.fn(),
	setInstanceTypeAccess: vi.fn(),
	fetchInstanceAccess: vi.fn(),
	fetchCredentialTypeSummaries: vi.fn(),
	fetchCredentialTypeUsage: vi.fn(),
	fetchTypeProjectPolicies: vi.fn(),
	showError: vi.fn(),
	showMessage: vi.fn(),
}));

vi.mock('../type-availability-policies.api', () => mocks);

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mocks.showError, showMessage: mocks.showMessage }),
}));

const policy = (
	version: number,
	rules: InstancePolicy<'credential'>['rules'] = [],
): InstancePolicy<'credential'> => ({
	scopeId: 'scope-1',
	rules,
	defaultAction: 'allow',
	version,
	warnings: [],
});

const access = (
	version: number,
	types: InstanceTypeAccessResponse['types'] = [
		{ name: 'bitlyApi', access: 'allow', matchedRuleId: null },
		{ name: 'notionApi', access: 'deny', matchedRuleId: 'rule-1' },
	],
): InstanceTypeAccessResponse => ({ scopeId: 'scope-1', version, defaultAction: 'allow', types });

const written = (version: number, types: InstanceTypeAccessResponse['types']) => ({
	...policy(version),
	warnings: [],
	access: access(version, types),
});

const BITLY_DENIED = [
	{ name: 'bitlyApi', access: 'deny' as const, matchedRuleId: 'new' },
	{ name: 'notionApi', access: 'deny' as const, matchedRuleId: 'rule-1' },
];

const renderTab = createComponentRenderer(CredentialTypesTab);

const BOTH_SCOPES: Scope[] = ['nodeTypePolicy:manage', 'credentialTypePolicy:manage'];

const setup = async (
	arrangeAccessReads?: () => void,
	scopes: Scope[] = ['credentialTypePolicy:manage'],
	{ projectPoliciesEnabled = true } = {},
) => {
	const pinia = createTestingPinia({ stubActions: false });
	useSettingsStore().isModuleActive = vi.fn(() => true);
	setProjectPoliciesFlag(projectPoliciesEnabled);
	useRBACStore().setGlobalScopes(scopes);
	vi.spyOn(useTypeAvailabilityPoliciesStore(), 'reload').mockResolvedValue();
	arrangeAccessReads?.();
	await useInstancePolicyStore().load(['credential']);
	return renderTab({ pinia });
};

const { accessCell, usageCells, projectsCell } = policyTableCells('bitlyApi');

const projectLists = (
	types: TypeProjectPoliciesResponse['types'] = {
		bitlyApi: { restrictedBy: ['finance'], optedInBy: [] },
	},
): TypeProjectPoliciesResponse => ({ projects: { finance: FINANCE }, types });

const restrictBitly = async (getByTestId: (id: string) => HTMLElement) => {
	await userEvent.click(accessCell(getByTestId));
	await userEvent.click(await findPopupItem(MENU_ITEM, 'Restricted'));
};

describe('CredentialTypesTab', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.fetchInstancePolicy.mockResolvedValue(policy(1));
		mocks.fetchInstanceAccess.mockResolvedValue(access(1));
		mocks.fetchCredentialTypeUsage.mockResolvedValue({
			bitlyApi: { uses: 3, workflows: 2, activeWorkflows: 1, projects: 1 },
		} satisfies CredentialTypeUsageResponse);
		mocks.fetchCredentialTypeSummaries.mockResolvedValue(
			new Map([
				['bitlyApi', { displayName: 'Bitly API', iconUrl: 'icons/bitly.svg' }],
				['notionApi', { displayName: 'Notion API' }],
			]),
		);
	});

	describe('Projects column', () => {
		beforeEach(() => {
			mocks.fetchTypeProjectPolicies.mockResolvedValue(projectLists());
		});

		it('shows the projects that restrict each credential type to a user with both scopes', async () => {
			const { findByText, getByTestId } = await setup(undefined, BOTH_SCOPES);

			await findByText('Bitly API');
			await waitFor(() =>
				expect(projectsCell(getByTestId)).toHaveTextContent('Restricted in Finance Automation'),
			);
			expect(projectsCell(getByTestId, 'notionApi')).toHaveTextContent('—');
			expect(mocks.fetchTypeProjectPolicies).toHaveBeenCalledWith(expect.anything(), 'credential');
		});

		it('has no Projects column and reads no project lists without both scopes', async () => {
			const { findByText, queryByRole, queryByTestId } = await setup();

			await findByText('Bitly API');
			expect(queryByRole('columnheader', { name: 'Projects' })).not.toBeInTheDocument();
			expect(queryByTestId('instance-policy-projects-bitlyApi')).not.toBeInTheDocument();
			expect(mocks.fetchTypeProjectPolicies).not.toHaveBeenCalled();
		});

		it('has no Projects column and reads no project lists when project policies are off', async () => {
			const { findByText, queryByRole, queryByTestId } = await setup(undefined, BOTH_SCOPES, {
				projectPoliciesEnabled: false,
			});

			await findByText('Bitly API');
			expect(queryByRole('columnheader', { name: 'Projects' })).not.toBeInTheDocument();
			expect(queryByTestId('instance-policy-projects-bitlyApi')).not.toBeInTheDocument();
			expect(mocks.fetchTypeProjectPolicies).not.toHaveBeenCalled();
		});

		it('reads the project lists again when the tab opens again', async () => {
			const first = await setup(undefined, BOTH_SCOPES);
			await waitFor(() =>
				expect(projectsCell(first.getByTestId)).toHaveTextContent(
					'Restricted in Finance Automation',
				),
			);
			first.unmount();
			// An admin deleted the only project policy that restricts Bitly API.
			mocks.fetchTypeProjectPolicies.mockResolvedValue(projectLists({}));

			const { getByTestId } = renderTab({ pinia: getActivePinia() });

			await waitFor(() => expect(projectsCell(getByTestId)).toHaveTextContent('—'));
			expect(mocks.fetchTypeProjectPolicies).toHaveBeenCalledTimes(2);
		});

		it('shows no value, and not the lists of the first read, when the read fails as the tab opens again', async () => {
			const first = await setup(undefined, BOTH_SCOPES);
			await waitFor(() =>
				expect(projectsCell(first.getByTestId)).toHaveTextContent(
					'Restricted in Finance Automation',
				),
			);
			first.unmount();
			mocks.fetchTypeProjectPolicies.mockRejectedValue(new Error('offline'));

			const { getByTestId } = renderTab({ pinia: getActivePinia() });

			await waitFor(() => expect(mocks.fetchTypeProjectPolicies).toHaveBeenCalledTimes(2));
			await waitFor(() => expect(projectsCell(getByTestId)).toHaveTextContent('—'));
			expect(projectsCell(getByTestId)).not.toHaveTextContent('Finance Automation');
		});

		it('asks for the projects of a credential type on a click of its cell', async () => {
			const { getByTestId, emitted } = await setup(undefined, BOTH_SCOPES);
			await waitFor(() =>
				expect(projectsCell(getByTestId)).toHaveTextContent('Restricted in Finance Automation'),
			);

			await userEvent.click(projectsCell(getByTestId));

			expect(emitted('openProjects')).toEqual([['bitlyApi', 'Bitly API']]);
		});
	});

	it('lists every credential type with its display name and access', async () => {
		const { findByText, getByTestId } = await setup();

		expect(await findByText('Bitly API')).toBeInTheDocument();
		expect(await findByText('Notion API')).toBeInTheDocument();
		expect(mocks.fetchInstanceAccess).toHaveBeenCalledWith(
			expect.anything(),
			'credential',
			undefined,
		);
		expect(accessCell(getByTestId, 'notionApi')).toHaveTextContent('Restricted');
	});

	it('has no Community option in the access filter', async () => {
		const { findByText, getByRole } = await setup();
		await findByText('Bitly API');

		await userEvent.click(accessFilter(getByRole));

		expect(await findPopupItem(MENU_ITEM, 'All (2)')).toBeInTheDocument();
		expect(popupLabels(MENU_ITEM).some((label) => label.startsWith('Community'))).toBe(false);
	});

	it('shows the type name when the display names do not load', async () => {
		const summaries = createDeferredPromise<Map<string, unknown>>();
		mocks.fetchCredentialTypeSummaries.mockReturnValue(summaries.promise);
		const { findByText, getByText } = await setup();
		await findByText('bitlyApi');

		summaries.reject(new Error('offline'));
		await summaries.promise.catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(getByText('bitlyApi')).toBeInTheDocument();
		expect(mocks.showError).not.toHaveBeenCalled();
	});

	it('shows the usage of each credential type', async () => {
		const { findByText, getByTestId } = await setup();
		await findByText('Bitly API');

		await waitFor(() => expect(usageCells(getByTestId)).toEqual(['3', '2', '1']));
		expect(mocks.fetchCredentialTypeUsage).toHaveBeenCalledTimes(1);
	});

	it('shows 0 usage for a credential type that no workflow uses', async () => {
		const { findByText, getByTestId } = await setup();
		await findByText('Notion API');

		await waitFor(() => expect(usageCells(getByTestId, 'notionApi')).toEqual(['0', '0', '0']));
	});

	it('shows no usage value while the usage loads', async () => {
		const usage = createDeferredPromise<CredentialTypeUsageResponse>();
		mocks.fetchCredentialTypeUsage.mockReturnValue(usage.promise);
		const { findByText, getByTestId } = await setup();
		await findByText('Notion API');

		expect(usageCells(getByTestId, 'notionApi')).toEqual(['—', '—', '—']);

		usage.resolve({});
		await waitFor(() => expect(usageCells(getByTestId, 'notionApi')).toEqual(['0', '0', '0']));
	});

	it('shows the rows with no usage value when the usage does not load', async () => {
		mocks.fetchCredentialTypeUsage.mockRejectedValue(new Error('offline'));
		const { findByText, getByTestId } = await setup();
		await findByText('Bitly API');
		await waitFor(() => expect(mocks.fetchCredentialTypeUsage).toHaveBeenCalled());
		await flushPromises();

		expect(accessCell(getByTestId, 'notionApi')).toHaveTextContent('Restricted');
		expect(usageCells(getByTestId)).toEqual(['—', '—', '—']);
		expect(usageCells(getByTestId, 'notionApi')).toEqual(['—', '—', '—']);
		expect(mocks.showError).not.toHaveBeenCalled();
	});

	it('shows the usage when only the display names do not load', async () => {
		mocks.fetchCredentialTypeSummaries.mockRejectedValue(new Error('offline'));
		const { findByText, getByTestId } = await setup();
		await findByText('bitlyApi');

		await waitFor(() => expect(usageCells(getByTestId)).toEqual(['3', '2', '1']));
	});

	it('sends the access of only the changed credential type', async () => {
		// No workflow uses the type, so the change applies with no review.
		mocks.fetchCredentialTypeUsage.mockResolvedValue({});
		mocks.fetchInstancePolicy.mockResolvedValue(policy(1));
		mocks.setInstanceTypeAccess.mockResolvedValue(written(2, BITLY_DENIED));
		const { findByText, getByTestId } = await setup();
		await findByText('Bitly API');

		await restrictBitly(getByTestId);

		await waitFor(() =>
			expect(mocks.setInstanceTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'credential',
				{ changes: [{ type: 'bitlyApi', access: 'deny' }], version: 1 },
				undefined,
			),
		);
		expect(mocks.setInstanceTypeAccess).toHaveBeenCalledTimes(1);
		expect(mocks.fetchInstancePolicy).not.toHaveBeenCalledWith(expect.anything(), 'node');
		// The change applies at once: no dialog asks the admin to confirm it.
		expect(document.querySelector('[role="dialog"],[role="alertdialog"]')).toBeNull();
		await waitFor(() => expect(accessCell(getByTestId)).toHaveTextContent('Restricted'));
		// The save returns the access, so the store does not read it again.
		expect(mocks.fetchInstanceAccess).toHaveBeenCalledTimes(1);
	});

	it('moves the focus to the access filter when a changed row leaves the filter', async () => {
		mocks.setInstanceTypeAccess.mockResolvedValue(written(2, BITLY_DENIED));
		const { findByText, getByTestId, queryByTestId, getByRole } = await setup();
		await findByText('Bitly API');
		const filter = accessFilter(getByRole);
		await userEvent.click(filter);
		await userEvent.click(await findPopupItem(MENU_ITEM, 'Allowed (1)'));
		const counts = createDeferredPromise<CredentialTypeUsageResponse>();
		mocks.fetchCredentialTypeUsage.mockReturnValue(counts.promise);

		await restrictBitly(getByTestId);
		await waitFor(() => expect(accessCell(getByTestId)).toHaveFocus());
		counts.resolve({});

		await waitFor(() => expect(filter).toHaveFocus());
		expect(queryByTestId('instance-policy-open-bitlyApi')).not.toBeInTheDocument();
	});

	it('keeps the focus in the row when a changed row stays in the table', async () => {
		mocks.fetchCredentialTypeUsage.mockResolvedValue({});
		mocks.setInstanceTypeAccess.mockResolvedValue(written(2, BITLY_DENIED));
		const { findByText, getByTestId } = await setup();
		await findByText('Bitly API');

		await restrictBitly(getByTestId);

		await waitFor(() => expect(accessCell(getByTestId)).toHaveTextContent('Restricted'));
		await waitFor(() => expect(accessCell(getByTestId)).toHaveFocus());
	});

	it('shows the saved value again when the save fails', async () => {
		mocks.fetchCredentialTypeUsage.mockResolvedValue({});
		mocks.setInstanceTypeAccess.mockRejectedValue(
			new ResponseError('boom', { httpStatusCode: 500 }),
		);
		const { findByText, getByTestId } = await setup();
		await findByText('Bitly API');

		await restrictBitly(getByTestId);

		await waitFor(() => expect(mocks.showError).toHaveBeenCalled());
		await waitFor(() => expect(accessCell(getByTestId)).toHaveTextContent('Allowed'));
		expect(mocks.fetchInstanceAccess).toHaveBeenCalledTimes(1);
	});

	it('loads the access list again when the policy changed after the page loaded', async () => {
		mocks.fetchCredentialTypeUsage.mockResolvedValue({});
		mocks.setInstanceTypeAccess.mockRejectedValue(
			new ResponseError('stale', { httpStatusCode: 409 }),
		);
		mocks.fetchInstancePolicy.mockResolvedValueOnce(policy(1)).mockResolvedValue(policy(5));
		const { findByText, getByTestId } = await setup(() =>
			mocks.fetchInstanceAccess
				.mockResolvedValueOnce(access(1))
				.mockResolvedValue(
					access(5, [{ name: 'bitlyApi', access: 'deny', matchedRuleId: 'other-admin' }]),
				),
		);
		await findByText('Bitly API');

		await restrictBitly(getByTestId);

		// After the save, the store reads the access list again.
		await waitFor(() => expect(mocks.fetchInstanceAccess).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(accessCell(getByTestId)).toHaveTextContent('Restricted'));
		expect(mocks.setInstanceTypeAccess).toHaveBeenCalledTimes(1);
	});

	it('shows the saved value again when the page cannot edit the policy', async () => {
		mocks.fetchCredentialTypeUsage.mockResolvedValue({});
		mocks.setInstanceTypeAccess.mockRejectedValue(
			new ResponseError('several documents', { httpStatusCode: 409 }),
		);
		const { findByText, getByTestId } = await setup();
		await findByText('Bitly API');

		await restrictBitly(getByTestId);

		await waitFor(() => expect(mocks.showMessage).toHaveBeenCalled());
		await waitFor(() => expect(accessCell(getByTestId)).toHaveTextContent('Allowed'));
	});

	it('shows a type that a rule leaves open to project opt-in as read-only', async () => {
		mocks.fetchInstanceAccess.mockResolvedValue(
			access(1, [{ name: 'bitlyApi', access: 'delegate', matchedRuleId: 'rule-1' }]),
		);

		const { findByText, getByTestId } = await setup();
		await findByText('Bitly API');

		const cell = getByTestId('instance-policy-access-bitlyApi');
		expect(cell).toHaveTextContent('Projects decide');
		expect(within(cell).queryByRole('button')).not.toBeInTheDocument();
	});

	it('tells the admin when the access list does not load', async () => {
		mocks.fetchInstanceAccess.mockRejectedValue(new Error('offline'));

		await setup();

		await waitFor(() =>
			expect(mocks.showError).toHaveBeenCalledWith(
				expect.any(Error),
				'Could not load the access of the types',
			),
		);
	});

	it('keeps rows editable when the default action leaves types open to project opt-in', async () => {
		mocks.fetchCredentialTypeUsage.mockResolvedValue({});
		mocks.fetchInstanceAccess.mockResolvedValue(
			access(1, [{ name: 'bitlyApi', access: 'delegate', matchedRuleId: null }]),
		);

		mocks.setInstanceTypeAccess.mockResolvedValue(
			written(2, [{ name: 'bitlyApi', access: 'deny', matchedRuleId: 'new' }]),
		);
		const { findByText, getByTestId } = await setup();
		await findByText('Bitly API');

		expect(accessCell(getByTestId)).toHaveAccessibleName('Access of Bitly API');
		await restrictBitly(getByTestId);

		await waitFor(() =>
			expect(mocks.setInstanceTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'credential',
				expect.objectContaining({ changes: [{ type: 'bitlyApi', access: 'deny' }] }),
				undefined,
			),
		);
	});

	it('allows the selected credential types at once with no review, then clears the selection', async () => {
		mocks.setInstanceTypeAccess.mockResolvedValue(
			written(2, [
				{ name: 'bitlyApi', access: 'allow', matchedRuleId: null },
				{ name: 'notionApi', access: 'allow', matchedRuleId: null },
			]),
		);
		const { findByRole, getByRole, getByTestId, queryByTestId } = await setup();
		// Waits for the rows to render.
		await findByRole('checkbox', { name: 'Select Bitly API' });
		await userEvent.click(rowCheckbox(getByRole, 'Bitly API'));
		await userEvent.click(rowCheckbox(getByRole, 'Notion API'));

		await userEvent.click(getByTestId('policy-bulk-allow'));

		await waitFor(() => expect(queryByTestId('selected-items-info')).not.toBeInTheDocument());
		expect(accessCell(getByTestId, 'notionApi')).toHaveTextContent('Allowed');
		// Bitly API is already allowed, so the save leaves it out.
		expect(mocks.setInstanceTypeAccess).toHaveBeenCalledTimes(1);
		expect(mocks.setInstanceTypeAccess.mock.calls[0][2].changes).toEqual([
			{ type: 'notionApi', access: 'allow' },
		]);
	});
});
