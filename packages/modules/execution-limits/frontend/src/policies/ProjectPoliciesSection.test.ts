import type { ExecutionLimitPolicyDto, ExecutionLimitPolicyListDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { makeRestApiRequest, ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import { createPinia } from 'pinia';
import { ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { EXECUTION_LIMITS_POLICY_VIEW } from '../execution-limits.constants';
import ProjectPoliciesSection from './ProjectPoliciesSection.vue';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));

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
	return { useToast: () => ({ showError }) };
});

vi.mock('@n8n/composables/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

function policy(overrides: Partial<ExecutionLimitPolicyDto>): ExecutionLimitPolicyDto {
	return {
		id: 'p1',
		name: 'Standard team',
		description: null,
		periodUnit: 'month',
		maxExecutions: 1000,
		projectCount: 1,
		scopes: [],
		...overrides,
	};
}

const firstPage: ExecutionLimitPolicyListDto = {
	data: [
		policy({ id: 'p1', name: 'Standard team', projectCount: 1 }),
		policy({
			id: 'p2',
			name: 'Large team',
			periodUnit: 'week',
			maxExecutions: 1500,
			projectCount: 4,
		}),
		policy({ id: 'p3', name: 'Sandbox', maxExecutions: null, projectCount: 0 }),
	],
	nextCursor: null,
};

const router = createRouter({
	history: createMemoryHistory(),
	routes: [
		{
			path: '/policies/:policyId',
			name: EXECUTION_LIMITS_POLICY_VIEW,
			component: { template: '<div />' },
		},
	],
});

const renderSection = createComponentRenderer(ProjectPoliciesSection, {
	global: { plugins: [router], stubs: { RouterLink: false } },
});
const render = () => renderSection({ pinia: createPinia() });

function respondWith(...pages: ExecutionLimitPolicyListDto[]) {
	for (const page of pages) vi.mocked(makeRestApiRequest).mockResolvedValueOnce(page);
}

async function submitNewPolicy(
	findByRole: (role: string, options: { name: string }) => Promise<HTMLElement>,
) {
	await userEvent.click(await findByRole('button', { name: 'Create policy' }));
	await userEvent.type(await findByRole('textbox', { name: 'Name' }), 'Small team');
	await userEvent.click(
		within(await findByRole('dialog', { name: 'Create workflow limit policy' })).getByRole(
			'button',
			{ name: 'Create policy' },
		),
	);
}

describe('ProjectPoliciesSection', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(makeRestApiRequest).mockReset();
		executionLimitsAccess.canUpdate = true;
	});

	it('shows a card for each policy with its name, limit and project count', async () => {
		respondWith(firstPage);
		const { getByRole, findAllByTestId } = render();

		const cards = await findAllByTestId('limit-policy-card');

		expect(getByRole('heading', { name: 'Project policies' })).toBeInTheDocument();
		expect(cards).toHaveLength(3);
		expect(cards[0]).toHaveTextContent('Standard team');
		expect(cards[0]).toHaveTextContent('1 project');
		expect(cards[0]).toHaveTextContent('1k/mo');
		expect(cards[1]).toHaveTextContent('Large team');
		expect(cards[1]).toHaveTextContent('4 projects');
		expect(cards[1]).toHaveTextContent('1.5k/wk');
	});

	it('links each card to the page of its policy', async () => {
		respondWith(firstPage);
		const { findByRole } = render();

		expect(await findByRole('link', { name: 'Large team' })).toHaveAttribute(
			'href',
			'/policies/p2',
		);
	});

	it('shows No limits yet for a policy with no maximum', async () => {
		respondWith(firstPage);
		const { findAllByTestId } = render();

		const cards = await findAllByTestId('limit-policy-card');

		expect(cards[2]).toHaveTextContent('No limits yet');
	});

	it('shows Not assigned for a policy with no project', async () => {
		respondWith(firstPage);
		const { findAllByTestId } = render();

		const details = await findAllByTestId('limit-policy-card-details');

		expect(details[2]).toHaveTextContent('Not assigned');
	});

	it('shows Load more and appends the next page on a click', async () => {
		respondWith(
			{ data: firstPage.data.slice(0, 2), nextCursor: 'c1' },
			{ data: firstPage.data.slice(2), nextCursor: null },
		);
		const { findByTestId, findAllByTestId, queryByTestId } = render();

		await fireEvent.click(await findByTestId('limit-policies-load-more'));

		await waitFor(async () => expect(await findAllByTestId('limit-policy-card')).toHaveLength(3));
		expect(vi.mocked(makeRestApiRequest).mock.lastCall?.[3]).toEqual({ cursor: 'c1' });
		expect(queryByTestId('limit-policies-load-more')).not.toBeInTheDocument();
	});

	it('shows no Load more when nextCursor is null', async () => {
		respondWith(firstPage);
		const { findAllByTestId, queryByTestId } = render();

		await findAllByTestId('limit-policy-card');

		expect(queryByTestId('limit-policies-load-more')).not.toBeInTheDocument();
	});

	it('shows the empty state when the API returns no policy', async () => {
		let resolve: (page: ExecutionLimitPolicyListDto) => void = () => {};
		vi.mocked(makeRestApiRequest).mockReturnValueOnce(
			new Promise((r) => {
				resolve = r;
			}),
		);
		const { getByText, queryByTestId, findByTestId } = render();
		expect(queryByTestId('limit-policies-empty')).not.toBeInTheDocument();

		resolve({ data: [], nextCursor: null });

		await findByTestId('limit-policies-empty');
		expect(getByText('No project policies yet')).toBeInTheDocument();
		expect(
			getByText('Set limits for a group of projects. Projects don’t share the limit.'),
		).toBeInTheDocument();
		expect(queryByTestId('limit-policy-card')).not.toBeInTheDocument();
	});

	it('sends the policies page event with the number of policies in the first page', async () => {
		respondWith(
			{ data: firstPage.data, nextCursor: 'c1' },
			{ data: [policy({ id: 'p4', name: 'Extra' })], nextCursor: null },
		);
		const { findByTestId } = render();
		await fireEvent.click(await findByTestId('limit-policies-load-more'));
		await waitAllPromises();

		expect(track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.EXECUTION_LIMITS.USER_OPENED_EXECUTION_LIMIT_POLICIES_PAGE,
			{ policy_count: 3 },
		);
	});

	it('shows the API error in a toast, no empty state and no event when the policies cannot be loaded', async () => {
		const error = new Error('Network error');
		vi.mocked(makeRestApiRequest).mockRejectedValueOnce(error);
		const { queryByTestId } = render();

		await waitFor(() =>
			expect(useToast().showError).toHaveBeenCalledExactlyOnceWith(
				error,
				'Could not load the project policies',
			),
		);
		expect(queryByTestId('limit-policies-empty')).not.toBeInTheDocument();
		expect(track).not.toHaveBeenCalled();
	});

	it('shows the API error in a toast and keeps the cards when Load more fails', async () => {
		const error = new Error('Network error');
		respondWith({ data: firstPage.data, nextCursor: 'c1' });
		vi.mocked(makeRestApiRequest).mockRejectedValueOnce(error);
		const { findByTestId, getAllByTestId } = render();

		await fireEvent.click(await findByTestId('limit-policies-load-more'));

		await waitFor(() =>
			expect(useToast().showError).toHaveBeenCalledExactlyOnceWith(
				error,
				'Could not load the project policies',
			),
		);
		expect(getAllByTestId('limit-policy-card')).toHaveLength(3);
		expect(getAllByTestId('limit-policies-load-more')).toHaveLength(1);
	});

	it('creates a policy with no limit from Create policy and opens its page', async () => {
		respondWith(firstPage);
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(
			policy({ id: 'p9', name: 'Small team', maxExecutions: null, projectCount: 0 }),
		);
		const { findByRole } = render();

		await submitNewPolicy(findByRole);

		await waitFor(() => expect(router.currentRoute.value.params).toEqual({ policyId: 'p9' }));
		expect(makeRestApiRequest).toHaveBeenLastCalledWith(
			expect.anything(),
			'POST',
			'/execution-limits/policies',
			{ name: 'Small team', periodUnit: 'month', maxExecutions: null },
		);
	});

	it('keeps the dialog open on a name in use, shows the error on the field and sends name_taken', async () => {
		respondWith(firstPage);
		vi.mocked(makeRestApiRequest).mockRejectedValueOnce(
			new ResponseError('Name in use', { httpStatusCode: 409 }),
		);
		const { findByRole, getByRole } = render();

		await submitNewPolicy(findByRole);

		const name = getByRole('textbox', { name: 'Name' });
		await waitFor(() => expect(name).toHaveAttribute('aria-invalid', 'true'));
		expect(name).toHaveAccessibleDescription('A policy with this name already exists');
		expect(getByRole('dialog')).toBeInTheDocument();
		expect(useToast().showError).not.toHaveBeenCalled();
		expect(track).toHaveBeenLastCalledWith(
			TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAW_EXECUTION_LIMIT_POLICY_ERROR,
			{ error: 'name_taken', action: 'created' },
		);
	});

	it('shows other create errors in a toast and sends no error event', async () => {
		const error = new ResponseError('Server error', { httpStatusCode: 500 });
		respondWith(firstPage);
		vi.mocked(makeRestApiRequest).mockRejectedValueOnce(error);
		const { findByRole, getByRole } = render();

		await submitNewPolicy(findByRole);

		await waitFor(() =>
			expect(useToast().showError).toHaveBeenCalledExactlyOnceWith(
				error,
				'Could not create the policy',
			),
		);
		expect(getByRole('textbox', { name: 'Name' })).not.toHaveAttribute('aria-invalid');
		expect(track).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.EXECUTION_LIMITS.USER_SAW_EXECUTION_LIMIT_POLICY_ERROR,
			expect.anything(),
		);
	});

	it('hides Create policy without the permission to update the limits', async () => {
		executionLimitsAccess.canUpdate = false;
		respondWith(firstPage);
		const { findAllByTestId, queryByRole } = render();

		await findAllByTestId('limit-policy-card');

		expect(queryByRole('button', { name: 'Create policy' })).not.toBeInTheDocument();
	});
});
