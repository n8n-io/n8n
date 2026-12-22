import { fireEvent } from '@testing-library/vue';
import { defineComponent } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import AgentQualityLanding, {
	type CheckRun,
} from '@/features/agents/components/quality/AgentQualityLanding.vue';

// The tile has its own test. Here it only shows what the card gives it.
const RunTileStub = defineComponent({
	name: 'AgentRunTile',
	props: ['title', 'phase', 'lines', 'focusLineId', 'startedAt', 'paused'],
	template: `<div data-test-id="run-tile" :data-paused="String(paused)"
		:data-lines="lines.map((line) => line.text).join('|')" />`,
});

const renderComponent = createComponentRenderer(AgentQualityLanding, {
	global: {
		stubs: {
			AgentRunTile: RunTileStub,
			AgentQualityModelTable: true,
			AgentModelSelector: true,
		},
	},
});

const run = (text: string): CheckRun => ({
	phase: 'running',
	lines: [{ id: 'agent', role: 'agent', kind: 'thinking', text, runId: 'run-1' }],
	startedAt: 0,
});

const props = (checkRun: CheckRun) => ({
	baselineRows: [],
	triedRows: [],
	state: 'checking' as const,
	checkRun,
	selectedId: 'now',
	projectId: 'project-1',
	tryModels: {},
	tryCredentials: null,
	modelsLoading: false,
});

describe('AgentQualityLanding', () => {
	it('pauses the updates of a running check, and shows where it is on resume', async () => {
		const { getByTestId, rerender } = renderComponent({ props: props(run('First')) });

		await fireEvent.click(getByTestId('agent-quality-checking-pause'));
		await rerender(props(run('Second')));

		// The check goes on, but the card keeps what it showed when the user paused it.
		expect(getByTestId('run-tile').dataset.lines).toBe('First');
		expect(getByTestId('run-tile').dataset.paused).toBe('true');
		expect(getByTestId('agent-quality-checking-pause')).toHaveAttribute('aria-pressed', 'true');

		await fireEvent.click(getByTestId('agent-quality-checking-pause'));

		expect(getByTestId('run-tile').dataset.lines).toBe('Second');
		expect(getByTestId('run-tile').dataset.paused).toBe('false');
	});

	it('shows a new check live after the one before was paused', async () => {
		const { getByTestId, rerender, queryByTestId } = renderComponent({
			props: props(run('First')),
		});
		await fireEvent.click(getByTestId('agent-quality-checking-pause'));

		await rerender({ ...props(run('First')), state: 'none', checkRun: undefined });
		expect(queryByTestId('run-tile')).toBeNull();
		await rerender(props(run('Next check')));

		expect(getByTestId('run-tile').dataset.lines).toBe('Next check');
		expect(getByTestId('run-tile').dataset.paused).toBe('false');
	});
});
