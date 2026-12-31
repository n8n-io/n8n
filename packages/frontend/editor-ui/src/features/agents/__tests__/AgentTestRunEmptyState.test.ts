import type { AgentTestScenario, GenerateAgentTestScenariosResponse } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { configure, fireEvent, waitFor } from '@testing-library/vue';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';
import AgentTestRunEmptyState from '@/features/agents/components/chatMode/AgentTestRunEmptyState.vue';
import { clearAgentTestScenariosCache } from '@/features/agents/composables/useAgentTestScenarios';
import type { AgentJsonConfig } from '@/features/agents/types';

configure({ testIdAttribute: 'data-testid' });

const { generateAgentTestScenariosMock } = vi.hoisted(() => ({
	generateAgentTestScenariosMock: vi.fn(),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost:5678' } }),
}));

vi.mock('@/features/agents/composables/useAgentApi', () => ({
	generateAgentTestScenarios: (...args: unknown[]) => generateAgentTestScenariosMock(...args),
}));

const readyConfig: AgentJsonConfig = {
	name: 'Support Agent',
	instructions: 'Answer billing questions from customers.',
	model: 'openai/gpt-4o',
	credential: 'cred-1',
};

function response(scenarios: AgentTestScenario[]): GenerateAgentTestScenariosResponse {
	return { scenarios };
}

const renderEmptyState = createComponentRenderer(AgentTestRunEmptyState, {
	pinia: createTestingPinia(),
	props: { agentConfig: readyConfig, projectId: 'project-1', agentId: 'agent-1', versionKey: 'v1' },
});

describe('AgentTestRunEmptyState', () => {
	beforeEach(() => {
		generateAgentTestScenariosMock.mockReset();
		clearAgentTestScenariosCache();
	});

	it.each([
		['gym', 'Uses a test copy of your apps. Holds every send and change for you to review.'],
		[
			'llm-mock',
			'App replies are made up on this instance. Holds every send and change for you to review.',
		],
		['none', "This instance can't simulate your apps, so the agent's app calls are blocked."],
		// A server without the `backend` field (before n8n#46756) must not get a wrong claim.
		[undefined, 'Holds every send and change for you to review.'],
	] as const)('describes the %s backend in the intro box', (simulationBackend, description) => {
		const { getByRole, getByTestId } = renderEmptyState({
			props: { agentConfig: null, simulationBackend },
		});

		expect(getByRole('region', { name: 'Test your agent safely' })).toBe(
			getByTestId('agent-test-run-intro'),
		);
		expect(getByTestId('agent-test-run-intro-description').textContent?.trim()).toBe(description);
	});

	it.each([
		[true, 1],
		[false, 0],
	])('says that replies can use the model of the agent: %s', (mayUseAgentModel, count) => {
		const { queryAllByText } = renderEmptyState({
			props: { agentConfig: null, simulationBackend: 'gym', mayUseAgentModel },
		});

		expect(
			queryAllByText(
				"Some app replies can be made up by the agent's model. This uses its tokens or credits.",
			),
		).toHaveLength(count);
	});

	it('generates scenarios on open, shows them as cards, and sends the clicked one', async () => {
		let resolve!: (value: GenerateAgentTestScenariosResponse) => void;
		generateAgentTestScenariosMock.mockReturnValueOnce(
			new Promise((res) => {
				resolve = res;
			}),
		);
		const beforeGenerate = vi.fn().mockResolvedValue(undefined);

		const { getByRole, getByTestId, getAllByTestId, queryByTestId, emitted } = renderEmptyState({
			props: { beforeGenerate },
		});

		expect(getByTestId('agent-test-run-scenarios-loading')).toHaveTextContent(
			'Writing scenarios from the instructions…',
		);
		await waitFor(() => expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(1));
		expect(beforeGenerate).toHaveBeenCalledTimes(1);
		expect(generateAgentTestScenariosMock).toHaveBeenCalledWith(
			{ baseUrl: 'http://localhost:5678' },
			'project-1',
			'agent-1',
		);

		resolve(
			response([
				{ prompt: 'I was charged twice for Pro', source: { type: 'chat' } },
				{ prompt: 'Can someone check the refund?', source: { type: 'channel', label: '#support' } },
			]),
		);
		await flushPromises();

		expect(queryByTestId('agent-test-run-scenarios-loading')).not.toBeInTheDocument();
		expect(queryByTestId('agent-test-run-starter-chips')).not.toBeInTheDocument();
		expect(getByRole('group', { name: 'Try a scenario or write your own' })).toBe(
			getByTestId('agent-test-run-scenario-cards'),
		);
		const cards = getAllByTestId('agent-test-run-scenario-card');
		expect(cards).toHaveLength(2);
		expect(cards[0]).toHaveTextContent('I was charged twice for Pro');
		expect(cards[1]).toHaveTextContent('Can someone check the refund?');
		expect(getAllByTestId('agent-test-run-scenario-source')).toHaveLength(1);
		expect(getByTestId('agent-test-run-scenario-source')).toHaveTextContent('#support');

		await fireEvent.click(cards[1]);
		expect(emitted('select-prompt')).toEqual([['Can someone check the refund?']]);
	});

	it('shows the generic starters when generation fails, and tries again on the next open', async () => {
		generateAgentTestScenariosMock
			.mockRejectedValueOnce(new Error('Model unavailable'))
			.mockResolvedValueOnce(response([{ prompt: 'Recovered scenario' }]));

		const first = renderEmptyState();
		await flushPromises();

		expect(first.queryByTestId('agent-test-run-scenario-cards')).not.toBeInTheDocument();
		const chips = first.getAllByTestId('agent-test-run-starter-chip');
		expect(chips.map((chip) => chip.textContent?.trim())).toEqual([
			'Summarize what needs attention right now',
			'Draft an update for the team',
		]);
		await fireEvent.click(chips[0]);
		expect(first.emitted('select-prompt')).toEqual([['Summarize what needs attention right now']]);
		first.unmount();

		const second = renderEmptyState();
		await flushPromises();

		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(2);
		expect(second.getByTestId('agent-test-run-scenario-card')).toHaveTextContent(
			'Recovered scenario',
		);
	});

	it('shows the generic starters when generation returns no scenarios', async () => {
		generateAgentTestScenariosMock.mockResolvedValueOnce(response([{ prompt: '   ' }]));

		const { getAllByTestId, queryByTestId } = renderEmptyState();
		await flushPromises();

		expect(queryByTestId('agent-test-run-scenario-cards')).not.toBeInTheDocument();
		expect(getAllByTestId('agent-test-run-starter-chip')).toHaveLength(2);
	});

	it('shows the generic starters without a request when the agent cannot generate scenarios', async () => {
		const beforeGenerate = vi.fn();
		const { getAllByTestId, queryByTestId } = renderEmptyState({
			props: { agentConfig: { ...readyConfig, instructions: '  ' }, beforeGenerate },
		});
		await flushPromises();

		expect(queryByTestId('agent-test-run-scenarios-loading')).not.toBeInTheDocument();
		expect(getAllByTestId('agent-test-run-starter-chip')).toHaveLength(2);
		expect(beforeGenerate).not.toHaveBeenCalled();
		expect(generateAgentTestScenariosMock).not.toHaveBeenCalled();
	});

	it('generates scenarios when the agent becomes ready while the empty state shows', async () => {
		generateAgentTestScenariosMock.mockResolvedValueOnce(response([{ prompt: 'Ready scenario' }]));

		const { getAllByTestId, getByTestId, rerender } = renderEmptyState({
			props: { agentConfig: { ...readyConfig, credential: '' } },
		});
		await flushPromises();
		expect(getAllByTestId('agent-test-run-starter-chip')).toHaveLength(2);
		expect(generateAgentTestScenariosMock).not.toHaveBeenCalled();

		await rerender({ agentConfig: readyConfig });
		await flushPromises();

		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(1);
		expect(getByTestId('agent-test-run-scenario-card')).toHaveTextContent('Ready scenario');
	});

	it('generates again on the next open when an empty result arrives after the empty state closed', async () => {
		let resolve!: (value: GenerateAgentTestScenariosResponse) => void;
		generateAgentTestScenariosMock
			.mockReturnValueOnce(
				new Promise((res) => {
					resolve = res;
				}),
			)
			.mockResolvedValueOnce(response([{ prompt: 'Second try' }]));

		const first = renderEmptyState();
		await waitFor(() => expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(1));
		first.unmount();
		resolve(response([]));
		await flushPromises();

		const second = renderEmptyState();
		await flushPromises();

		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(2);
		expect(second.getByTestId('agent-test-run-scenario-card')).toHaveTextContent('Second try');
	});

	it('reuses the scenarios of the same agent version and generates again for a new version', async () => {
		generateAgentTestScenariosMock
			.mockResolvedValueOnce(response([{ prompt: 'Version one scenario' }]))
			.mockResolvedValueOnce(response([{ prompt: 'Version two scenario' }]));

		const first = renderEmptyState();
		await flushPromises();
		first.unmount();

		const reopened = renderEmptyState();
		await flushPromises();
		expect(reopened.getByTestId('agent-test-run-scenario-card')).toHaveTextContent(
			'Version one scenario',
		);
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(1);
		reopened.unmount();

		const changed = renderEmptyState({ props: { versionKey: 'v2' } });
		await flushPromises();
		expect(changed.getByTestId('agent-test-run-scenario-card')).toHaveTextContent(
			'Version two scenario',
		);
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(2);
	});

	it('loads again when the version changes and drops the result for the old version', async () => {
		let resolveOld!: (value: GenerateAgentTestScenariosResponse) => void;
		generateAgentTestScenariosMock
			.mockReturnValueOnce(
				new Promise((res) => {
					resolveOld = res;
				}),
			)
			.mockResolvedValueOnce(response([{ prompt: 'Version two scenario' }]));

		const { getByTestId, getAllByTestId, rerender } = renderEmptyState();
		await waitFor(() => expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(1));

		await rerender({ versionKey: 'v2' });
		await flushPromises();
		expect(generateAgentTestScenariosMock).toHaveBeenCalledTimes(2);
		expect(getByTestId('agent-test-run-scenario-card')).toHaveTextContent('Version two scenario');

		resolveOld(response([{ prompt: 'Version one scenario' }]));
		await flushPromises();
		const cards = getAllByTestId('agent-test-run-scenario-card');
		expect(cards).toHaveLength(1);
		expect(cards[0]).toHaveTextContent('Version two scenario');
	});
});
