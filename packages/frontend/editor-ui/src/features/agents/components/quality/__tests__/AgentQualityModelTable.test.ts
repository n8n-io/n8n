import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { createComponentRenderer } from '@/__tests__/render';

import AgentQualityModelTable, {
	type ModelTableRow,
} from '@/features/agents/components/quality/AgentQualityModelTable.vue';

const renderComponent = createComponentRenderer(AgentQualityModelTable, {
	props: { selectedId: 'm1', radioName: 'models', tableLabel: 'Models' },
});

const row = (overrides: Partial<ModelTableRow> = {}): ModelTableRow => ({
	id: 'm1',
	kind: 'model',
	label: 'Tried',
	model: 'openai/gpt',
	cells: [],
	summary: 'Cheaper',
	...overrides,
});

describe('AgentQualityModelTable decisions', () => {
	it('shows the decision text of a row', () => {
		const { getByTestId } = renderComponent({
			props: {
				rows: [row({ decision: { kind: 'undone', text: 'Undone · Ada · Dec 17' } })],
			},
		});

		expect(getByTestId('agent-quality-decision')).toHaveTextContent('Undone · Ada · Dec 17');
	});

	it('emits keep with the row id', async () => {
		const user = userEvent.setup();
		const { getByTestId, emitted } = renderComponent({
			props: { rows: [row()], canKeep: true },
		});

		await user.click(getByTestId('agent-quality-keep-current'));

		expect(emitted().keep).toEqual([['m1']]);
	});

	it('hides Keep current when canKeep is false', () => {
		const { queryByTestId } = renderComponent({ props: { rows: [row()], canKeep: false } });

		expect(queryByTestId('agent-quality-keep-current')).not.toBeInTheDocument();
	});

	it('hides Apply on a row that cannot be applied, and keeps View details', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: { rows: [row({ canApply: false })] },
		});

		expect(queryByTestId('agent-quality-use')).not.toBeInTheDocument();
		expect(getByTestId('agent-quality-model-details')).toBeInTheDocument();
	});

	it('shows Undo instead of Apply and Keep on a dismissed row', async () => {
		const user = userEvent.setup();
		const { getByTestId, queryByTestId, emitted } = renderComponent({
			props: {
				rows: [row({ decision: { kind: 'dismissed', text: 'Dismissed · Ada · Dec 17' } })],
				canKeep: true,
			},
		});

		expect(queryByTestId('agent-quality-use')).not.toBeInTheDocument();
		expect(queryByTestId('agent-quality-keep-current')).not.toBeInTheDocument();
		await user.click(getByTestId('agent-quality-undo-dismissal'));

		expect(emitted().undoDismissal).toEqual([['m1']]);
	});

	it('shows only the label on a dismissed row when canKeep is false', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				rows: [row({ decision: { kind: 'dismissed', text: 'Dismissed · Ada · Dec 17' } })],
				canKeep: false,
			},
		});

		expect(getByTestId('agent-quality-decision')).toHaveTextContent('Dismissed · Ada · Dec 17');
		expect(queryByTestId('agent-quality-undo-dismissal')).not.toBeInTheDocument();
	});
});
