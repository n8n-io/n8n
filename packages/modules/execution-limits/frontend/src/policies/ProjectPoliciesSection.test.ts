import type { ExecutionLimitPolicyDto, ExecutionLimitPolicyListDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { fireEvent, waitFor } from '@testing-library/vue';
import { createPinia } from 'pinia';
import { EXECUTION_LIMITS_POLICY_VIEW } from '../execution-limits.constants';
import ProjectPoliciesSection from './ProjectPoliciesSection.vue';

const { track, push } = vi.hoisted(() => ({ track: vi.fn(), push: vi.fn() }));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ push }),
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

const renderSection = createComponentRenderer(ProjectPoliciesSection);
const render = () => renderSection({ pinia: createPinia() });

function respondWith(...pages: ExecutionLimitPolicyListDto[]) {
	for (const page of pages) vi.mocked(makeRestApiRequest).mockResolvedValueOnce(page);
}

describe('ProjectPoliciesSection', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(makeRestApiRequest).mockReset();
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

	it('opens the page of a policy on a click on its card', async () => {
		respondWith(firstPage);
		const { findAllByTestId } = render();

		await fireEvent.click((await findAllByTestId('limit-policy-card'))[1]);

		expect(push).toHaveBeenCalledExactlyOnceWith({
			name: EXECUTION_LIMITS_POLICY_VIEW,
			params: { policyId: 'p2' },
		});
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
});
