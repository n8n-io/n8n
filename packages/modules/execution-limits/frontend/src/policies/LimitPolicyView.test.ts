import type { ExecutionLimitPolicyDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { makeRestApiRequest, ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { waitFor } from '@testing-library/vue';
import { createPinia } from 'pinia';
import { ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { EXECUTION_LIMITS_POLICY_VIEW, EXECUTION_LIMITS_VIEW } from '../execution-limits.constants';
import LimitPolicyView from './LimitPolicyView.vue';

const track = vi.hoisted(() => vi.fn());

const executionLimitsAccess = vi.hoisted(() => ({ canUpdate: true }));
vi.mock('../composables/useExecutionLimitsAccess', () => ({
	useExecutionLimitsAccess: () => ({
		canUpdateExecutionLimits: ref(executionLimitsAccess.canUpdate),
	}),
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/rest-api-client')>()),
	makeRestApiRequest: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => {
	const showError = vi.fn();
	const showMessage = vi.fn();
	return { useToast: () => ({ showError, showMessage }) };
});

vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

function policy(overrides: Partial<ExecutionLimitPolicyDto> = {}): ExecutionLimitPolicyDto {
	return {
		id: 'p1',
		name: 'Standard team',
		description: null,
		periodUnit: 'month',
		maxExecutions: 1000,
		projectCount: 2,
		scopes: [],
		...overrides,
	};
}

const router = createRouter({
	history: createMemoryHistory(),
	routes: [
		{ path: '/', name: EXECUTION_LIMITS_VIEW, component: { template: '<div />' } },
		{ path: '/policies/:policyId', name: EXECUTION_LIMITS_POLICY_VIEW, component: LimitPolicyView },
	],
});

const renderComponent = createComponentRenderer(LimitPolicyView, {
	global: { plugins: [router] },
});

async function renderView() {
	await router.push({ name: EXECUTION_LIMITS_POLICY_VIEW, params: { policyId: 'p1' } });
	return renderComponent({ pinia: createPinia() });
}

function respond({
	get = async () => policy(),
	patch = async (body) => ({ ...policy(), ...body }),
	post = async (body) => policy({ id: 'p2', projectCount: 0, ...body }),
	del = async () => undefined,
}: {
	get?: () => Promise<unknown>;
	patch?: (body: Partial<ExecutionLimitPolicyDto>) => Promise<unknown>;
	post?: (body: Partial<ExecutionLimitPolicyDto>) => Promise<unknown>;
	del?: () => Promise<unknown>;
} = {}) {
	vi.mocked(makeRestApiRequest).mockImplementation(async (_context, method, _url, body) => {
		if (method === 'GET') return await get();
		if (method === 'POST') return await post(body as Partial<ExecutionLimitPolicyDto>);
		if (method === 'DELETE') return await del();
		return await patch(body as Partial<ExecutionLimitPolicyDto>);
	});
}

async function render(stored = policy()) {
	respond({ get: async () => stored });
	const result = await renderView();
	await waitFor(() => expect(result.getByRole('radio', { name: 'Monthly' })).toBeInTheDocument());
	return result;
}

async function openMenuItem(
	getByRole: (role: string, options: { name: string }) => HTMLElement,
	findByText: (text: string) => Promise<HTMLElement>,
	label: string,
) {
	await userEvent.click(getByRole('button', { name: 'Policy actions' }));
	await userEvent.click(await findByText(label));
}

async function submitName(
	findByRole: (role: string, options: { name: string }) => Promise<HTMLElement>,
	name: string,
	submitLabel: string,
) {
	const input = await findByRole('textbox', { name: 'Name' });
	await userEvent.clear(input);
	await userEvent.type(input, name);
	await userEvent.click(await findByRole('button', { name: submitLabel }));
}

async function changeHardLimit(
	getByRole: (role: string, options: { name: string }) => HTMLElement,
) {
	const hardLimit = getByRole('spinbutton', { name: 'Hard limit' });
	await userEvent.clear(hardLimit);
	await userEvent.type(hardLimit, '2000');
	await userEvent.click(getByRole('button', { name: 'Save limits' }));
	return hardLimit;
}

describe('LimitPolicyView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		executionLimitsAccess.canUpdate = true;
	});

	it('shows the policy name, its description, the Limits tab and the limit from the server', async () => {
		const { getByRole, getByText } = await render(policy({ description: 'For steady teams' }));

		expect(makeRestApiRequest).toHaveBeenCalledWith(
			expect.anything(),
			'GET',
			'/execution-limits/policies/p1',
		);
		expect(getByRole('heading', { name: 'Standard team' })).toBeInTheDocument();
		expect(getByText('For steady teams')).toBeInTheDocument();
		expect(getByRole('tab', { name: 'Limits', selected: true })).toBeInTheDocument();
		expect(getByRole('radio', { name: 'Monthly' })).toBeChecked();
		expect(getByRole('spinbutton', { name: 'Hard limit' })).toHaveValue('1,000');
	});

	it('returns to Workflow limits from the back link', async () => {
		const { getByRole } = await render();

		await userEvent.click(getByRole('button', { name: 'Workflow limits' }));

		await waitFor(() => expect(router.currentRoute.value.name).toBe(EXECUTION_LIMITS_VIEW));
	});

	it('saves the period and the hard limit, shows the saved value and sends no event', async () => {
		const { getByRole, queryByTestId } = await render();

		const hardLimit = await changeHardLimit(getByRole);

		await waitFor(() => expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument());
		expect(makeRestApiRequest).toHaveBeenLastCalledWith(
			expect.anything(),
			'PATCH',
			'/execution-limits/policies/p1',
			{ periodUnit: 'month', maxExecutions: 2000 },
		);
		expect(hardLimit).toHaveValue('2,000');
		expect(useToast().showMessage).toHaveBeenCalledExactlyOnceWith({
			type: 'success',
			title: 'Limits saved',
		});
		expect(track).not.toHaveBeenCalled();
	});

	it('shows a limit above the instance limit on the hard limit field until an edit, and sends the error event', async () => {
		const { getByRole, getByTestId, queryByTestId } = await render();
		respond({
			patch: async () => {
				throw new ResponseError('Above the instance limit', { httpStatusCode: 400 });
			},
		});

		const hardLimit = await changeHardLimit(getByRole);

		await waitFor(() => expect(hardLimit).toHaveAttribute('aria-invalid', 'true'));
		expect(hardLimit).toHaveAccessibleDescription(
			expect.stringContaining('This is above the instance limit.'),
		);
		expect(hardLimit).toHaveFocus();
		expect(getByTestId('settings-save-bar')).toBeInTheDocument();
		expect(useToast().showError).not.toHaveBeenCalled();
		expect(useToast().showMessage).not.toHaveBeenCalled();
		expect(track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAW_EXECUTION_LIMIT_POLICY_ERROR,
			{ error: 'above_instance_limit', action: 'updated' },
		);

		await userEvent.clear(hardLimit);
		await userEvent.type(hardLimit, '500');
		await userEvent.tab();

		expect(hardLimit).not.toHaveAttribute('aria-invalid');

		await userEvent.click(getByRole('button', { name: 'Discard' }));

		await waitFor(() => expect(queryByTestId('settings-save-bar')).not.toBeInTheDocument());
		expect(hardLimit).toHaveValue('1,000');
		expect(hardLimit).not.toHaveAttribute('aria-invalid');
	});

	it('shows other save errors in a toast and not on the field', async () => {
		const error = new ResponseError('Server error', { httpStatusCode: 500 });
		const { getByRole } = await render();
		respond({
			patch: async () => {
				throw error;
			},
		});

		const hardLimit = await changeHardLimit(getByRole);

		await waitFor(() =>
			expect(useToast().showError).toHaveBeenCalledExactlyOnceWith(
				error,
				'Could not save the policy limits',
			),
		);
		expect(hardLimit).not.toHaveAttribute('aria-invalid');
		expect(track).not.toHaveBeenCalled();
	});

	it.each([404, 400])(
		'shows that the policy does not exist when the server answers %i',
		async (httpStatusCode) => {
			respond({
				get: async () => {
					throw new ResponseError('Not found', { httpStatusCode });
				},
			});
			const { findByText, getByRole, queryByRole } = await renderView();

			expect(await findByText('This policy does not exist')).toBeInTheDocument();
			expect(queryByRole('spinbutton', { name: 'Hard limit' })).not.toBeInTheDocument();
			await userEvent.click(getByRole('button', { name: 'Go to workflow limits' }));
			await waitFor(() => expect(router.currentRoute.value.name).toBe(EXECUTION_LIMITS_VIEW));
			expect(useToast().showError).not.toHaveBeenCalled();
		},
	);

	it('shows other load errors in a toast and no not-found message', async () => {
		const error = new ResponseError('Server error', { httpStatusCode: 500 });
		respond({
			get: async () => {
				throw error;
			},
		});
		const { queryByText } = await renderView();
		await waitAllPromises();

		expect(useToast().showError).toHaveBeenCalledExactlyOnceWith(
			error,
			'Could not load the policy',
		);
		expect(queryByText('This policy does not exist')).not.toBeInTheDocument();
	});

	it.each([
		{ projectCount: 2, scopes: [] },
		{ projectCount: 0, scopes: ['personalProjects' as const] },
	])(
		'shows no unassigned banner for $projectCount projects and scopes $scopes',
		async ({ projectCount, scopes }) => {
			const { queryByTestId } = await render(policy({ projectCount, scopes }));

			expect(queryByTestId('limit-policy-unassigned')).not.toBeInTheDocument();
		},
	);

	it('opens the Assignments tab from Assign it', async () => {
		const { getByText, queryByRole } = await render(policy({ projectCount: 0 }));

		expect(
			getByText('This policy changes nothing until you assign it to a project.'),
		).toBeInTheDocument();
		await userEvent.click(getByText('Assign it'));

		await waitFor(() =>
			expect(queryByRole('spinbutton', { name: 'Hard limit' })).not.toBeInTheDocument(),
		);
		expect(router.currentRoute.value.query).toEqual({ tab: 'assignments' });
	});

	it('loads the other policy when the policy ID in the route changes', async () => {
		const { findByRole } = await render();
		respond({ get: async () => policy({ id: 'p2', name: 'Large team', maxExecutions: 5000 }) });

		await router.push({ name: EXECUTION_LIMITS_POLICY_VIEW, params: { policyId: 'p2' } });

		expect(await findByRole('heading', { name: 'Large team' })).toBeInTheDocument();
		expect(await findByRole('spinbutton', { name: 'Hard limit' })).toHaveValue('5,000');
	});

	it('disables the form and shows no menu without the permission to update the limits', async () => {
		executionLimitsAccess.canUpdate = false;
		const { getByRole, queryByRole } = await render();

		expect(getByRole('spinbutton', { name: 'Hard limit' })).toBeDisabled();
		expect(queryByRole('button', { name: 'Policy actions' })).not.toBeInTheDocument();
	});

	it('saves the new name from Edit details and shows it as the title', async () => {
		const { getByRole, findByText, findByRole, queryByRole } = await render();

		await openMenuItem(getByRole, findByText, 'Edit details');
		expect(await findByRole('textbox', { name: 'Name' })).toHaveValue('Standard team');
		await submitName(findByRole, 'Steady team', 'Save');

		expect(await findByRole('heading', { name: 'Steady team' })).toBeInTheDocument();
		expect(makeRestApiRequest).toHaveBeenLastCalledWith(
			expect.anything(),
			'PATCH',
			'/execution-limits/policies/p1',
			{ name: 'Steady team' },
		);
		await waitFor(() => expect(queryByRole('dialog')).not.toBeInTheDocument());
	});

	it('duplicates the policy with the default name and opens the page of the copy', async () => {
		const { getByRole, findByText, findByRole } = await render();

		await openMenuItem(getByRole, findByText, 'Duplicate');
		expect(await findByRole('textbox', { name: 'Name' })).toHaveValue('Standard team copy');
		await userEvent.click(await findByRole('button', { name: 'Create policy' }));

		await waitFor(() => expect(router.currentRoute.value.params).toEqual({ policyId: 'p2' }));
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			expect.anything(),
			'POST',
			'/execution-limits/policies/p1/duplicate',
			{ name: 'Standard team copy' },
		);
	});

	it.each([
		{ item: 'Edit details', submitLabel: 'Save', action: 'updated' },
		{ item: 'Duplicate', submitLabel: 'Create policy', action: 'duplicated' },
	])(
		'keeps the $item dialog open on a name in use and sends name_taken with $action',
		async ({ item, submitLabel, action }) => {
			const { findByText, findByRole, getByRole } = await render();
			const nameTaken = async () => {
				throw new ResponseError('Name in use', { httpStatusCode: 409 });
			};
			respond({ patch: nameTaken, post: nameTaken });

			await openMenuItem(getByRole, findByText, item);
			await submitName(findByRole, 'Large team', submitLabel);

			const name = getByRole('textbox', { name: 'Name' });
			await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
			expect(name).toHaveAccessibleDescription('A policy with this name already exists');
			expect(getByRole('dialog')).toBeInTheDocument();
			expect(track).toHaveBeenCalledExactlyOnceWith(
				TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAW_EXECUTION_LIMIT_POLICY_ERROR,
				{ error: 'name_taken', action },
			);
		},
	);

	it('deletes an unused policy after the confirmation and opens the policies page', async () => {
		const { getByRole, findByText, findByRole } = await render(
			policy({ projectCount: 0, scopes: [] }),
		);

		await openMenuItem(getByRole, findByText, 'Delete policy');
		expect(await findByText('Delete Standard team?')).toBeInTheDocument();
		await userEvent.click(await findByRole('button', { name: 'Delete policy' }));

		await waitFor(() => expect(router.currentRoute.value.name).toBe(EXECUTION_LIMITS_VIEW));
		expect(makeRestApiRequest).toHaveBeenCalledWith(
			expect.anything(),
			'DELETE',
			'/execution-limits/policies/p1',
		);
	});

	it.each([
		{ projectCount: 2, scopes: [] },
		{ projectCount: 0, scopes: ['newProjects' as const] },
	])(
		'disables Delete policy for $projectCount projects and scopes $scopes',
		async ({ projectCount, scopes }) => {
			const { getByRole, findByRole } = await render(policy({ projectCount, scopes }));

			await userEvent.click(getByRole('button', { name: 'Policy actions' }));

			expect(await findByRole('menuitem', { name: 'Delete policy' })).toHaveAttribute(
				'aria-disabled',
				'true',
			);
		},
	);

	it('shows a delete error in a toast and stays on the page', async () => {
		const error = new ResponseError('Server error', { httpStatusCode: 500 });
		const { getByRole, findByText, findByRole } = await render(
			policy({ projectCount: 0, scopes: [] }),
		);
		respond({
			del: async () => {
				throw error;
			},
		});

		await openMenuItem(getByRole, findByText, 'Delete policy');
		await userEvent.click(await findByRole('button', { name: 'Delete policy' }));

		await waitFor(() =>
			expect(useToast().showError).toHaveBeenCalledExactlyOnceWith(
				error,
				'Could not delete the policy',
			),
		);
		expect(router.currentRoute.value.name).toBe(EXECUTION_LIMITS_POLICY_VIEW);
	});
});
