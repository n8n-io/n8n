import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { defineComponent, type PropType } from 'vue';
import { fireEvent, waitFor } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import type { AssistantUsageDay, AssistantUsageResponse, InsightsDateRange } from '@n8n/api-types';
import { STORES } from '@n8n/stores';
import { createComponentRenderer } from '@/__tests__/render';
import {
	fetchAssistantUsage,
	fetchAssistantUsageProjects,
	fetchAssistantUsageUsers,
} from '../assistantUsage.api';
import AssistantUsage from '../components/usage/AssistantUsage.vue';

type ChartData = { datasets: Array<{ data: number[] }> };

const { charts } = vi.hoisted(() => ({
	charts: [] as Array<{ data: ChartData }>,
}));

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({ baseText: (key: string) => key }),
}));

vi.mock('../assistantUsage.api', () => ({
	fetchAssistantUsage: vi.fn(),
	fetchAssistantUsageUsers: vi.fn(),
	fetchAssistantUsageProjects: vi.fn(),
}));

// A native select, with the numeric values, the disabled periods and the label slot of the real one.
vi.mock('@n8n/design-system', async (importOriginal) => ({
	...(await importOriginal()),
	N8nSelect2: defineComponent({
		props: {
			modelValue: { type: Number, required: true },
			items: {
				type: Array as PropType<Array<{ value: number; label: string; disabled?: boolean }>>,
				required: true,
			},
		},
		emits: ['update:modelValue'],
		template: `
			<select :value="modelValue" @change="$emit('update:modelValue', Number($event.target.value))">
				<option v-for="item in items" :key="item.value" :value="item.value" :disabled="item.disabled">
					<slot name="item-label" :item="item">{{ item.label }}</slot>
				</option>
			</select>`,
	}),
	// The real tooltip opens on a pointer timer, which is slow on CI. The stub keeps the text in the DOM.
	N8nTooltip: defineComponent({
		props: { content: { type: String, default: '' } },
		template: '<span :data-tooltip="content"><slot /></span>',
	}),
}));

// Chart.js needs a canvas. The stub keeps the data that each chart gets.
vi.mock('@n8n/design-system/charts', () => ({
	Bar: defineComponent({
		props: {
			data: { type: Object as PropType<ChartData>, required: true },
			options: { type: Object, required: true },
		},
		setup(props) {
			charts.push(props);
			return () => null;
		},
	}),
}));

function day(date: string, counts: Partial<AssistantUsageDay> = {}): AssistantUsageDay {
	return {
		date,
		conversations: 0,
		messages: 0,
		workflowsCreated: 0,
		agentsCreated: 0,
		dataTablesCreated: 0,
		inputTokens: 0,
		outputTokens: 0,
		...counts,
	};
}

const usage: AssistantUsageResponse = {
	summary: {
		conversations: 3,
		messages: 7,
		activeUsers: 2,
		workflowsCreated: 1,
		agentsCreated: 0,
		dataTablesCreated: 0,
	},
	byDay: [
		day('2026-11-27', { conversations: 1, messages: 2, inputTokens: 1000, outputTokens: 50 }),
		day('2026-11-28', {
			conversations: 2,
			messages: 5,
			workflowsCreated: 1,
			inputTokens: 60_709,
			outputTokens: 920,
		}),
	],
};

// A button that selects one project, in place of the project picker.
const ProjectFilterStub = defineComponent({
	emits: ['update:modelValue'],
	template:
		'<button data-test-id="select-project" @click="$emit(\'update:modelValue\', { id: \'project-1\' })" />',
});

const renderComponent = createComponentRenderer(AssistantUsage, {
	global: { stubs: { ProjectFilter: ProjectFilterStub } },
});

async function selectPeriod(select: HTMLElement, label: string): Promise<void> {
	const option = Array.from(select.querySelectorAll('option')).find(
		(element) => element.textContent?.trim() === label,
	);
	await fireEvent.update(select, option!.value);
}

/** The Insights date ranges that the license allows, as the backend sends them. */
function insightsSettings(licensedKeys: Array<InsightsDateRange['key']>) {
	const keys: Array<InsightsDateRange['key']> = ['week', 'month', 'quarter', 'year'];
	return {
		summary: true,
		dashboard: true,
		dateRanges: keys.map((key) => ({
			key,
			licensed: licensedKeys.includes(key),
			granularity: 'day' as const,
		})),
		earliestDataDate: null,
	};
}

function useInsightsLicense(licensedKeys: Array<InsightsDateRange['key']>): void {
	createTestingPinia({
		initialState: {
			[STORES.SETTINGS]: { moduleSettings: { insights: insightsSettings(licensedKeys) } },
		},
	});
}

describe('AssistantUsage', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date(2026, 10, 28, 15, 30));
		charts.length = 0;
		vi.mocked(fetchAssistantUsage).mockResolvedValue(usage);
		vi.mocked(fetchAssistantUsageUsers).mockResolvedValue({
			count: 1,
			data: [
				{
					userId: 'user-1',
					firstName: 'Alice',
					lastName: 'Archer',
					email: 'alice@example.com',
					conversations: 3,
					messages: 7,
					workflowsCreated: 1,
					agentsCreated: 0,
					dataTablesCreated: 0,
					inputTokens: 61_709,
					outputTokens: 970,
					lastUsedAt: '2026-11-28T14:00:00.000Z',
				},
			],
		});
		vi.mocked(fetchAssistantUsageProjects).mockResolvedValue({
			count: 2,
			data: [
				{
					projectId: 'personal-1',
					name: 'Alice Archer <alice@example.com>',
					type: 'personal',
					conversations: 2,
					messages: 4,
					workflowsCreated: 0,
					agentsCreated: 0,
					dataTablesCreated: 0,
					inputTokens: 50_000,
					outputTokens: 500,
				},
				{
					projectId: null,
					name: null,
					type: null,
					conversations: 1,
					messages: 3,
					workflowsCreated: 1,
					agentsCreated: 0,
					dataTablesCreated: 0,
					inputTokens: 11_709,
					outputTokens: 470,
				},
			],
		});
		useInsightsLicense(['week', 'month', 'quarter', 'year']);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	it('shows the totals of the last 30 days, today included', async () => {
		const { findByTestId } = renderComponent();

		expect(await findByTestId('assistant-usage-kpi-messages')).toHaveTextContent(/^7$/);
		expect(fetchAssistantUsage).toHaveBeenCalledWith(expect.anything(), {
			startDate: new Date(2026, 9, 30),
			endDate: new Date(2026, 10, 28, 15, 30),
			projectId: undefined,
		});
	});

	it('shows the tokens of each day under the conversations', async () => {
		const { findByTestId } = renderComponent();

		await findByTestId('assistant-usage-tokens');
		const [conversations, tokens] = charts;
		expect(conversations.data.datasets[0].data).toEqual([1, 2]);
		expect(tokens.data.datasets[0].data).toEqual([1050, 61_629]);
	});

	it('shows the tokens of each user as a short total', async () => {
		const { findByTestId } = renderComponent();

		expect(await findByTestId('assistant-usage-users-tokens-user-1')).toHaveTextContent('62.7K');
		expect(fetchAssistantUsageUsers).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ skip: 0, take: 10, sortBy: 'messages:desc' }),
		);
	});

	it('shows the tokens of each project, the most tokens first, with the name of the person of a personal project', async () => {
		const { findByTestId } = renderComponent();

		const table = await findByTestId('assistant-usage-projects');
		await waitFor(() => expect(table).toHaveTextContent('Alice Archer'));
		expect(table).not.toHaveTextContent('alice@example.com');
		expect(table).toHaveTextContent('instanceAi.usage.projects.personal');
		expect(table).toHaveTextContent('instanceAi.usage.projects.none');
		expect(await findByTestId('assistant-usage-projects-tokens-personal-1')).toHaveTextContent(
			'50.5K',
		);
		expect(fetchAssistantUsageProjects).toHaveBeenCalledWith(expect.anything(), {
			startDate: new Date(2026, 9, 30),
			endDate: new Date(2026, 10, 28, 15, 30),
			skip: 0,
			take: 10,
			sortBy: 'tokens:desc',
		});
	});

	it('hides the projects when one project is selected', async () => {
		const { findByTestId, getByTestId, queryByTestId } = renderComponent();
		await findByTestId('assistant-usage-projects');

		await fireEvent.click(getByTestId('select-project'));

		await waitFor(() => expect(queryByTestId('assistant-usage-projects')).not.toBeInTheDocument());
		expect(fetchAssistantUsage).toHaveBeenLastCalledWith(
			expect.anything(),
			expect.objectContaining({ projectId: 'project-1' }),
		);
		expect(getByTestId('assistant-usage-users')).toBeInTheDocument();
	});

	it('shows the empty state when nobody used the Assistant', async () => {
		vi.mocked(fetchAssistantUsage).mockResolvedValue({
			summary: {
				...usage.summary,
				conversations: 0,
				messages: 0,
				activeUsers: 0,
				workflowsCreated: 0,
			},
			byDay: [day('2026-11-28')],
		});

		const { findByTestId, queryByTestId } = renderComponent();

		expect(await findByTestId('assistant-usage-empty')).toBeVisible();
		expect(queryByTestId('assistant-usage-users')).toBeNull();
	});

	it('shows the charts for a period with tokens but no messages', async () => {
		vi.mocked(fetchAssistantUsage).mockResolvedValue({
			summary: {
				...usage.summary,
				conversations: 0,
				messages: 0,
				activeUsers: 0,
				workflowsCreated: 0,
			},
			byDay: [day('2026-11-28', { inputTokens: 900, outputTokens: 40 })],
		});

		const { findByTestId, queryByTestId } = renderComponent();

		expect(await findByTestId('assistant-usage-tokens')).toBeVisible();
		expect(queryByTestId('assistant-usage-empty')).toBeNull();
	});

	it('loads the usage of another period', async () => {
		const { findByTestId, getByTestId } = renderComponent();
		await findByTestId('assistant-usage-kpis');

		await selectPeriod(getByTestId('assistant-usage-period'), 'instanceAi.usage.period.last7Days');

		await waitFor(() =>
			expect(fetchAssistantUsage).toHaveBeenLastCalledWith(
				expect.anything(),
				expect.objectContaining({ startDate: new Date(2026, 10, 22) }),
			),
		);
		await waitFor(() =>
			expect(fetchAssistantUsageUsers).toHaveBeenLastCalledWith(
				expect.anything(),
				expect.objectContaining({ startDate: new Date(2026, 10, 22), skip: 0 }),
			),
		);
	});

	it('removes the old usage when the usage of another period does not load', async () => {
		const { findByTestId, getByTestId, queryByTestId } = renderComponent();
		await findByTestId('assistant-usage-kpis');
		vi.mocked(fetchAssistantUsage).mockRejectedValueOnce(new Error('Server error'));

		await selectPeriod(getByTestId('assistant-usage-period'), 'instanceAi.usage.period.last7Days');

		await waitFor(() => expect(queryByTestId('assistant-usage-kpis')).toBeNull());
		expect(getByTestId('assistant-usage-error')).toBeVisible();
	});

	it('loads the usage again when the user retries after an error', async () => {
		vi.mocked(fetchAssistantUsage).mockRejectedValueOnce(new Error('Server error'));
		const { findByTestId, getByRole } = renderComponent();
		await findByTestId('assistant-usage-error');

		await fireEvent.click(getByRole('button', { name: 'generic.retry' }));

		expect(await findByTestId('assistant-usage-kpis')).toBeVisible();
		expect(fetchAssistantUsage).toHaveBeenCalledTimes(2);
	});

	it('disables the periods that are longer than the Insights history of the license', async () => {
		useInsightsLicense(['week', 'month']);
		const { findByTestId, getByTestId } = renderComponent();
		await findByTestId('assistant-usage-kpis');

		const options = Array.from(getByTestId('assistant-usage-period').querySelectorAll('option'));

		expect(options.map((option) => [option.textContent?.trim(), option.disabled])).toEqual([
			['instanceAi.usage.period.last7Days', false],
			['instanceAi.usage.period.last30Days', false],
			['instanceAi.usage.period.last90Days', true],
			['instanceAi.usage.period.last12Months', true],
		]);
	});

	it('shows a lock and an upgrade tooltip on the periods that the license does not allow', async () => {
		useInsightsLicense(['week', 'month']);
		const { findByTestId, getByTestId, queryByTestId } = renderComponent();
		await findByTestId('assistant-usage-kpis');

		expect(queryByTestId('assistant-usage-period-locked-7')).not.toBeInTheDocument();
		expect(queryByTestId('assistant-usage-period-locked-30')).not.toBeInTheDocument();
		expect(queryByTestId('assistant-usage-period-locked-90')).toBeInTheDocument();
		expect(queryByTestId('assistant-usage-period-locked-365')).toBeInTheDocument();

		expect(
			getByTestId('assistant-usage-period-locked-90').closest('[data-tooltip]'),
		).toHaveAttribute('data-tooltip', 'instanceAi.usage.period.locked');
	});

	it('starts with the longest period of the license when 30 days are not allowed', async () => {
		useInsightsLicense(['week']);
		const { findByTestId } = renderComponent();
		await findByTestId('assistant-usage-kpis');

		expect(fetchAssistantUsage).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ startDate: new Date(2026, 10, 22) }),
		);
	});
});
