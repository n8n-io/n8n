import { fireEvent, waitFor } from '@testing-library/vue';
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

// The table has its own logic. Here it shows the rows it gets, the picker slot and the add row.
const ModelTableStub = defineComponent({
	name: 'AgentQualityModelTable',
	props: ['rows', 'addRow'],
	emits: ['add', 'noteAction'],
	template: `<div>
		<span v-for="row in rows" :key="row.id" data-test-id="row" :data-kind="row.kind">{{ row.id }}</span>
		<slot v-if="rows.some((row) => row.kind === 'pending')" name="picker" />
		<button data-test-id="add" :disabled="!!addRow.disabledReason" @click="$emit('add')">
			{{ addRow.disabledReason }}
		</button>
		<button data-test-id="note-action" @click="$emit('noteAction', 'now')" />
	</div>`,
});

const open = vi.fn();
const ModelSelectorStub = defineComponent({
	name: 'AgentModelSelector',
	emits: ['change', 'close'],
	setup: () => ({ open }),
	template: `<div data-test-id="picker">
		<button data-test-id="pick" @click="$emit('change', { provider: 'openai', model: 'gpt-5' }, 'user')" />
		<button data-test-id="close" @click="$emit('close')" />
	</div>`,
});

const renderComponent = createComponentRenderer(AgentQualityLanding, {
	global: {
		stubs: {
			AgentRunTile: RunTileStub,
			AgentQualityModelTable: ModelTableStub,
			AgentModelSelector: ModelSelectorStub,
		},
	},
});

const run = (text: string): CheckRun => ({
	phase: 'running',
	lines: [{ id: 'agent', role: 'agent', kind: 'thinking', text, runId: 'run-1' }],
	startedAt: 0,
});

const props = (checkRun: CheckRun) => ({
	rows: [{ id: 'now', kind: 'now' as const, label: 'Now', cells: [] }],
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

	describe('Try a new model', () => {
		const idle = { ...props(run('')), state: 'none' as const, checkRun: undefined };

		it('adds a pending row with the picker open, and a pick starts the test', async () => {
			const { getByTestId, getAllByTestId, queryByTestId, emitted } = renderComponent({
				props: idle,
			});

			await fireEvent.click(getByTestId('add'));

			expect(getAllByTestId('row').map((row) => row.dataset.kind)).toEqual(['now', 'pending']);
			expect(open).toHaveBeenCalled();

			await fireEvent.click(getByTestId('pick'));

			expect(emitted('pickModel')).toEqual([[{ provider: 'openai', model: 'gpt-5' }]]);
			expect(queryByTestId('picker')).toBeNull();
		});

		it('removes the pending row when the picker closes without a pick', async () => {
			const { getByTestId, getAllByTestId, emitted } = renderComponent({ props: idle });

			await fireEvent.click(getByTestId('add'));
			await fireEvent.click(getByTestId('close'));

			await waitFor(() => expect(getAllByTestId('row')).toHaveLength(1));
			expect(emitted('pickModel')).toBeUndefined();
		});

		it('is disabled without examples, with the reason as text', async () => {
			const { getByTestId, getAllByTestId } = renderComponent({
				props: { ...idle, state: 'few' as const },
			});

			expect(getByTestId('add')).toBeDisabled();
			expect(getByTestId('add')).toHaveTextContent('Add an example first');
			await fireEvent.click(getByTestId('add'));
			expect(getAllByTestId('row')).toHaveLength(1);
		});
	});

	it('opens the test chat from the note of now', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { ...props(run('')), state: 'few' as const, checkRun: undefined },
		});

		await fireEvent.click(getByTestId('note-action'));

		expect(emitted('testAgent')).toHaveLength(1);
	});
});
