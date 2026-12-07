import { reactive } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { waitFor, within } from '@testing-library/vue';
import {
	clickDropdownItem,
	getDropdownItems,
	mockedStore,
	getTooltip,
	hoverTooltipTrigger,
} from '@/__tests__/utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import type { FrontendSettings } from '@n8n/api-types';
import userEvent from '@testing-library/user-event';
import { faker } from '@faker-js/faker';
import ExecutionsFilter from '../components/ExecutionsFilter.vue';
import type { IWorkflowShortResponse } from '@/Interface';
import type { ExecutionFilterType } from '../executions.types';
import { createComponentRenderer } from '@/__tests__/render';
import * as telemetryModule from '@n8n/composables/useTelemetry';
import type { Telemetry } from '@/app/plugins/telemetry';
import type { MockInstance } from 'vitest';
import * as restApiClient from '@n8n/rest-api-client';

vi.mock('@n8n/rest-api-client');

vi.mock('vue-router', () => ({
	useRoute: () =>
		reactive({
			location: {},
		}),
	RouterLink: vi.fn(),
}));

vi.mock('@/app/composables/usePageRedirectionHelper', () => ({
	usePageRedirectionHelper: () => ({
		goToUpgrade: vi.fn(),
	}),
}));

vi.mock('@/features/shared/tags/components/AnnotationTagsDropdown.ee.vue', () => ({
	default: {
		name: 'AnnotationTagsDropdown',
		template: '<div data-test-id="executions-filter-annotation-tags-select"></div>',
	},
}));

const defaultFilterState: ExecutionFilterType = {
	status: 'all',
	workflowId: 'all',
	annotationTags: [],
	startDate: '',
	endDate: '',
	metadata: [{ key: '', value: '', exactMatch: false }],
	vote: 'all',
	workflowVersionId: 'all',
	engine: 'all',
};

const workflowDataFactory = (): IWorkflowShortResponse => ({
	createdAt: faker.date.past().toDateString(),
	updatedAt: faker.date.past().toDateString(),
	id: faker.string.uuid(),
	name: faker.string.sample(),
	active: false,
	activeVersionId: null,
	tags: [],
});

const workflowsData = Array.from({ length: 10 }, workflowDataFactory);

/** Menu rows for a Select2 trigger or a Combobox2 field. The menu may be portaled. */
async function openFilterOptions(root: HTMLElement) {
	return [...(await getDropdownItems(root))];
}

let renderComponent: ReturnType<typeof createComponentRenderer>;
let settingsStore: ReturnType<typeof mockedStore<typeof useSettingsStore>>;

describe('ExecutionsFilter', () => {
	beforeEach(() => {
		renderComponent = createComponentRenderer(ExecutionsFilter, {
			props: {
				teleported: false,
			},
			pinia: createTestingPinia(),
		});

		settingsStore = mockedStore(useSettingsStore);

		settingsStore.settings = {
			enterprise: {
				advancedExecutionFilters: true,
			},
		} as FrontendSettings;
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	test('telemetry sent only once after component is mounted', async () => {
		const track = vi.fn();
		const spy = vi.spyOn(telemetryModule, 'useTelemetry');
		spy.mockImplementation(
			() =>
				({
					track,
				}) as unknown as Telemetry,
		);

		const { getByTestId } = renderComponent();
		await userEvent.click(getByTestId('executions-filter-button'));

		const customDataKeyInput = getByTestId('execution-filter-saved-data-key-input');

		await userEvent.type(customDataKeyInput, 'test');
		await userEvent.type(customDataKeyInput, 'key');

		expect(track).toHaveBeenCalledTimes(1);
	});

	test.each([
		['development', 'default', false, workflowsData],
		['development', 'default', true, workflowsData],
		['development', 'cloud', false, undefined],
		['development', 'cloud', true, undefined],
		['production', 'cloud', false, workflowsData],
		['production', 'cloud', true, undefined],
		['production', 'default', false, undefined],
		['production', 'default', true, workflowsData],
	])(
		'renders in %s environment on %s deployment with advancedExecutionFilters %s',
		async (_, __, advancedExecutionFilters, workflows) => {
			settingsStore.settings.enterprise.advancedExecutionFilters = advancedExecutionFilters;

			const { getByTestId, queryByTestId } = renderComponent({
				props: { workflows },
			});

			await userEvent.click(getByTestId('executions-filter-button'));
			await userEvent.hover(getByTestId('execution-filter-saved-data-key-input'));

			if (advancedExecutionFilters) {
				expect(queryByTestId('executions-filter-view-plans-link')).not.toBeInTheDocument();
			}

			expect(queryByTestId('executions-filter-reset-button')).not.toBeInTheDocument();

			const select = queryByTestId('executions-filter-workflows-select');
			if (workflows && workflows.length > 0) {
				expect(select).toBeVisible();
			} else {
				expect(select).not.toBeInTheDocument();
			}
		},
	);

	test('shows All Workflows as the selected workflow', async () => {
		const workflows = [
			{ ...workflowDataFactory(), id: 'all', name: 'All Workflows' },
			workflowDataFactory(),
		];
		const { getByTestId } = renderComponent({ props: { workflows } });

		await userEvent.click(getByTestId('executions-filter-button'));

		expect(
			within(getByTestId('executions-filter-workflows-select')).getByRole('combobox'),
		).toHaveValue('All Workflows');
	});

	test('state change', async () => {
		const { getByTestId, queryByTestId, emitted } = renderComponent();

		let filterChangedEvent = emitted().filterChanged;

		// Initial state: no active filters
		expect(queryByTestId('execution-filter-form')).not.toBeInTheDocument();
		expect(queryByTestId('executions-filter-reset-button')).not.toBeInTheDocument();
		expect(queryByTestId('execution-filter-badge')).not.toBeInTheDocument();

		// Open filter popover
		await userEvent.click(getByTestId('executions-filter-button'));
		expect(getByTestId('execution-filter-form')).toBeInTheDocument();

		const statusOptions = await openFilterOptions(getByTestId('executions-filter-status-select'));
		await clickDropdownItem(statusOptions[1]);
		filterChangedEvent = emitted().filterChanged;

		expect(filterChangedEvent).toHaveLength(1);
		expect(filterChangedEvent[0]).toEqual([{ ...defaultFilterState, status: 'error' }]);
		expect(getByTestId('executions-filter-reset-button')).toBeInTheDocument();
		expect(getByTestId('execution-filter-badge')).toBeInTheDocument();

		await userEvent.click(getByTestId('executions-filter-reset-button'));
		filterChangedEvent = emitted().filterChanged;

		expect(filterChangedEvent).toHaveLength(2);
		expect(filterChangedEvent[1]).toEqual([defaultFilterState]);
		expect(queryByTestId('executions-filter-reset-button')).not.toBeInTheDocument();
		expect(queryByTestId('execution-filter-badge')).not.toBeInTheDocument();
	});

	test('starts from the initial filters without emitting a change', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { initialFilters: { ...defaultFilterState, status: 'error' } },
		});

		expect(getByTestId('execution-filter-badge')).toHaveTextContent('1');
		expect(emitted().filterChanged).toBeUndefined();

		await userEvent.click(getByTestId('executions-filter-button'));
		const voteOptions = await openFilterOptions(
			getByTestId('executions-filter-annotation-vote-select'),
		);
		await clickDropdownItem(voteOptions[1]);

		expect(emitted().filterChanged).toEqual([
			[{ ...defaultFilterState, status: 'error', vote: 'up' }],
		]);
	});

	describe('engine', () => {
		test('filters by engine with the engine-v2 module active', async () => {
			settingsStore.isEngineV2Enabled = true;
			const { getByTestId, emitted } = renderComponent();

			await userEvent.click(getByTestId('executions-filter-button'));
			const select = getByTestId('executions-filter-engine-select');
			const options = await openFilterOptions(select);

			expect(options.map((option) => option.textContent?.trim())).toEqual([
				'Any engine',
				'Engine v1',
				'Engine v2',
			]);

			await clickDropdownItem(options[2]);

			expect(emitted().filterChanged).toEqual([[{ ...defaultFilterState, engine: 'v2' }]]);
			expect(getByTestId('execution-filter-badge')).toHaveTextContent('1');

			await userEvent.click(getByTestId('executions-filter-reset-button'));

			expect(emitted().filterChanged[1]).toEqual([defaultFilterState]);
		});

		test('hides the engine filter with the engine-v2 module inactive', async () => {
			settingsStore.isEngineV2Enabled = false;
			const { getByTestId, queryByTestId } = renderComponent();

			await userEvent.click(getByTestId('executions-filter-button'));

			expect(getByTestId('execution-filter-form')).toBeInTheDocument();
			expect(queryByTestId('executions-filter-engine-select')).not.toBeInTheDocument();
		});
	});

	test('shows annotation filters when advanced filters are enabled', async () => {
		const { getByTestId, queryByTestId } = renderComponent();

		await userEvent.click(getByTestId('executions-filter-button'));

		expect(queryByTestId('executions-filter-annotation-tags-select')).toBeInTheDocument();
		expect(queryByTestId('executions-filter-annotation-vote-select')).toBeInTheDocument();
	});

	test('hides annotation filters when advanced filters are disabled', async () => {
		settingsStore.settings.enterprise.advancedExecutionFilters = false;

		const { getByTestId, queryByTestId } = renderComponent();

		await userEvent.click(getByTestId('executions-filter-button'));

		expect(queryByTestId('executions-filter-annotation-tags-select')).not.toBeInTheDocument();
		expect(queryByTestId('executions-filter-annotation-vote-select')).not.toBeInTheDocument();
	});

	test('tracks telemetry for custom data filter usage', async () => {
		const track = vi.fn();
		const spy = vi.spyOn(telemetryModule, 'useTelemetry');
		spy.mockImplementation(
			() =>
				({
					track,
				}) as unknown as Telemetry,
		);

		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('executions-filter-button'));

		const keyInput = getByTestId('execution-filter-saved-data-key-input');

		// Verify the input is not disabled
		expect(keyInput).not.toBeDisabled();

		await userEvent.type(keyInput, 'custom-key');

		expect(track).toHaveBeenCalledWith('User filtered executions with custom data');
		expect(track).toHaveBeenCalledTimes(1);
	});

	test('handles metadata value input changes', async () => {
		const { getByTestId, emitted } = renderComponent();

		await userEvent.click(getByTestId('executions-filter-button'));

		const valueInput = getByTestId('execution-filter-saved-data-value-input');
		await userEvent.type(valueInput, 'test-value');

		const filterChangedEvents = emitted().filterChanged;
		expect(filterChangedEvents).toBeDefined();
		expect(filterChangedEvents.length).toBeGreaterThan(0);
	});

	test('handles exact match checkbox changes', async () => {
		const { getByTestId, emitted } = renderComponent();

		await userEvent.click(getByTestId('executions-filter-button'));

		const checkbox = getByTestId('execution-filter-saved-data-exact-match-checkbox');
		await userEvent.click(checkbox);

		const filterChangedEvents = emitted().filterChanged;
		expect(filterChangedEvents).toBeDefined();
		expect(filterChangedEvents.length).toBeGreaterThan(0);
	});

	test('shows upgrade link when advanced filters disabled', async () => {
		settingsStore.settings.enterprise.advancedExecutionFilters = false;

		const { getByTestId } = renderComponent();

		await userEvent.click(getByTestId('executions-filter-button'));

		// Verify the input field is present
		const keyInput = getByTestId('execution-filter-saved-data-key-input');
		expect(keyInput).toBeInTheDocument();

		// Hover and verify tooltip shows upgrade message
		await hoverTooltipTrigger(keyInput);
		await waitFor(() => {
			const tooltip = getTooltip();
			expect(tooltip).toHaveTextContent('Upgrade plan to filter executions by custom data');
			expect(tooltip).toHaveTextContent('View plans');
		});
	});

	describe('version filter', () => {
		const workflowId = faker.string.uuid();

		type ExecutionVersion = { versionId: string; name: string | null; createdAt: string };
		const makeVersions = (count: number): ExecutionVersion[] =>
			Array.from({ length: count }, (_, i) => ({
				versionId: faker.string.uuid(),
				createdAt: `2025-10-${String(10 + i).padStart(2, '0')}T10:00:00.000Z`,
				name: i === 0 ? 'Named version' : null,
			}));

		let makeRestApiRequestSpy: MockInstance;

		beforeEach(() => {
			makeRestApiRequestSpy = vi.spyOn(restApiClient, 'makeRestApiRequest');
		});

		it('should not show version select when no workflowId is provided', async () => {
			const { getByTestId, queryByTestId } = renderComponent();

			await userEvent.click(getByTestId('executions-filter-button'));

			expect(queryByTestId('executions-filter-version-select')).not.toBeInTheDocument();
		});

		it('should show version select when workflowId is provided and versions exist', async () => {
			makeRestApiRequestSpy.mockResolvedValue(makeVersions(3));

			const { getByTestId } = renderComponent({
				props: { workflowId },
			});

			await userEvent.click(getByTestId('executions-filter-button'));
			await waitFor(() => {
				expect(getByTestId('executions-filter-version-select')).toBeInTheDocument();
			});
		});

		it('should show disabled version select when version fetch returns empty', async () => {
			makeRestApiRequestSpy.mockResolvedValue([]);

			const { getByTestId } = renderComponent({
				props: { workflowId },
			});

			await userEvent.click(getByTestId('executions-filter-button'));
			await waitFor(() => {
				expect(makeRestApiRequestSpy).toHaveBeenCalled();
			});
			await waitFor(() => {
				const select = getByTestId('executions-filter-version-select');
				expect(select).toBeInTheDocument();
				expect(select).toHaveAttribute('data-disabled');
			});
		});

		it('should emit filter with workflowVersionId when a version is selected', async () => {
			const versions = makeVersions(2);
			makeRestApiRequestSpy.mockResolvedValue(versions);

			const { getByTestId, emitted } = renderComponent({
				props: { workflowId },
			});

			await userEvent.click(getByTestId('executions-filter-button'));
			await waitFor(() => {
				expect(getByTestId('executions-filter-version-select')).toBeInTheDocument();
			});

			const options = await openFilterOptions(getByTestId('executions-filter-version-select'));
			// First option is "Any version"
			await clickDropdownItem(options[1]);

			const filterChangedEvents = emitted().filterChanged;
			expect(filterChangedEvents).toBeDefined();
			const lastEvent = filterChangedEvents[filterChangedEvents.length - 1] as [
				ExecutionFilterType,
			];
			expect(lastEvent[0].workflowVersionId).toBe(versions[0].versionId);
		});

		it('should show loading spinner while versions are being fetched', async () => {
			const { promise, resolve } = Promise.withResolvers<ExecutionVersion[]>();
			makeRestApiRequestSpy.mockReturnValue(promise);

			const { getByTestId } = renderComponent({
				props: { workflowId },
			});

			await userEvent.click(getByTestId('executions-filter-button'));

			// While loading: select should be disabled with a spinner
			await waitFor(() => {
				const select = getByTestId('executions-filter-version-select');
				expect(select).toBeInTheDocument();
				expect(select).toHaveAttribute('data-disabled');
				expect(select.querySelector('.n8n-spinner')).toBeInTheDocument();
			});

			// Resolve the request
			resolve(makeVersions(2));

			// After loading: select should be enabled without spinner
			await waitFor(() => {
				const select = getByTestId('executions-filter-version-select');
				expect(select).not.toHaveAttribute('data-disabled');
			});
		});

		it('should not fetch versions until filter popover is opened', () => {
			makeRestApiRequestSpy.mockResolvedValue(makeVersions(2));

			renderComponent({
				props: { workflowId },
			});

			expect(makeRestApiRequestSpy).not.toHaveBeenCalled();
		});

		it('should fetch versions only once across multiple popover opens after success', async () => {
			makeRestApiRequestSpy.mockResolvedValue(makeVersions(2));

			const { getByTestId } = renderComponent({
				props: { workflowId },
			});

			// Open popover — triggers fetch
			await userEvent.click(getByTestId('executions-filter-button'));
			await waitFor(() => {
				expect(makeRestApiRequestSpy).toHaveBeenCalledTimes(1);
			});

			// Close and reopen popover — should not fetch again
			await userEvent.click(getByTestId('executions-filter-button'));
			await userEvent.click(getByTestId('executions-filter-button'));

			expect(makeRestApiRequestSpy).toHaveBeenCalledTimes(1);
		});

		it('should show enabled select when versions are loaded', async () => {
			makeRestApiRequestSpy.mockResolvedValue(makeVersions(3));

			const { getByTestId } = renderComponent({
				props: { workflowId },
			});

			await userEvent.click(getByTestId('executions-filter-button'));
			await waitFor(() => {
				const select = getByTestId('executions-filter-version-select');
				expect(select).toBeInTheDocument();
				expect(select).not.toHaveAttribute('data-disabled');
			});
		});

		it('should show disabled version select when version fetch fails', async () => {
			makeRestApiRequestSpy.mockRejectedValue(new Error('Not found'));

			const { getByTestId } = renderComponent({
				props: { workflowId },
			});

			await userEvent.click(getByTestId('executions-filter-button'));
			await waitFor(() => {
				expect(makeRestApiRequestSpy).toHaveBeenCalled();
			});
			await waitFor(() => {
				const select = getByTestId('executions-filter-version-select');
				expect(select).toBeInTheDocument();
				expect(select).toHaveAttribute('data-disabled');
			});
		});

		it('should retry fetching versions after a failed attempt', async () => {
			makeRestApiRequestSpy.mockRejectedValueOnce(new Error('Not found'));

			const { getByTestId } = renderComponent({
				props: { workflowId },
			});

			// First open — fetch fails
			await userEvent.click(getByTestId('executions-filter-button'));
			await waitFor(() => {
				expect(makeRestApiRequestSpy).toHaveBeenCalledTimes(1);
			});

			// Close and reopen — should retry
			makeRestApiRequestSpy.mockResolvedValue(makeVersions(2));
			await userEvent.click(getByTestId('executions-filter-button'));
			await userEvent.click(getByTestId('executions-filter-button'));

			await waitFor(() => {
				expect(makeRestApiRequestSpy).toHaveBeenCalledTimes(2);
			});
			await waitFor(() => {
				const select = getByTestId('executions-filter-version-select');
				expect(select).not.toHaveAttribute('data-disabled');
			});
		});
	});
});
