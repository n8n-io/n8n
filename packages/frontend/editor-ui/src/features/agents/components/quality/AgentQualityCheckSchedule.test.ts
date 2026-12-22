import type { QualityCheckSchedule } from '@n8n/api-types';
import { fireEvent } from '@testing-library/vue';
import { defineComponent, ref } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';

import AgentQualityCheckSchedule from './AgentQualityCheckSchedule.vue';

// A plain select, so the test changes the value without the popover of the real one.
const SelectStub = defineComponent({
	name: 'N8nSelect2',
	props: ['modelValue', 'items', 'disabled'],
	emits: ['update:model-value'],
	template: `<select :value="modelValue" :disabled="disabled"
		@change="$emit('update:model-value', $event.target.value)">
		<option v-for="item in items" :key="item.value" :value="item.value">{{ item.label }}</option>
	</select>`,
});

const renderComponent = createComponentRenderer(AgentQualityCheckSchedule, {
	// The select of the design system takes its name from its file.
	global: { stubs: { N8nSelect2: SelectStub, Select: SelectStub } },
});

const schedule = (overrides: Partial<QualityCheckSchedule> = {}): QualityCheckSchedule => ({
	agentId: 'agent-1',
	cadence: 'weekly',
	spendCapUsd: 5,
	runAsUserId: 'user-1',
	nextRunAt: '2026-12-21T09:00:00.000Z',
	lastRunAt: null,
	lastOutcome: null,
	lastError: null,
	lastComparisonId: null,
	...overrides,
});

describe('AgentQualityCheckSchedule', () => {
	it('saves a weekly check with the default cap', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { schedule: null, disabledReason: null },
		});

		await fireEvent.update(getByTestId('agent-quality-check-cadence'), 'weekly');

		expect(emitted('save')).toEqual([[{ cadence: 'weekly', spendCapUsd: 5 }]]);
	});

	it('goes back to the default cap when the next agent has no schedule', async () => {
		const { getByTestId, emitted, rerender } = renderComponent({
			props: { schedule: schedule({ cadence: 'disabled', spendCapUsd: 80 }), disabledReason: null },
		});

		await rerender({ schedule: null, disabledReason: null });
		await fireEvent.update(getByTestId('agent-quality-check-cadence'), 'weekly');

		expect(emitted('save')).toEqual([[{ cadence: 'weekly', spendCapUsd: 5 }]]);
	});

	it('shows the cap while the checks are off, so it is set before they turn on', () => {
		const { getByTestId } = renderComponent({
			props: { schedule: schedule({ cadence: 'disabled' }), disabledReason: null },
		});

		expect(getByTestId('agent-quality-check-cap')).toBeInTheDocument();
	});

	it('turns checks on with the cap that was typed first', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { schedule: null, disabledReason: null },
		});

		const input = getByTestId('agent-quality-check-cap').querySelector('input');
		if (!input) throw new Error('no cap input');
		await fireEvent.update(input, '20');
		// The input keeps its value on blur, which a click on the select causes first.
		await fireEvent.blur(input);
		await fireEvent.update(getByTestId('agent-quality-check-cadence'), 'weekly');

		expect(emitted('save')?.at(-1)).toEqual([{ cadence: 'weekly', spendCapUsd: 20 }]);
	});

	it('saves a new cap with the cadence of the schedule', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { schedule: schedule({ cadence: 'monthly' }), disabledReason: null },
		});

		const input = getByTestId('agent-quality-check-cap').querySelector('input');
		if (!input) throw new Error('no cap input');
		await fireEvent.update(input, '12');
		await fireEvent.blur(input);

		expect(emitted('save')).toEqual([[{ cadence: 'monthly', spendCapUsd: 12 }]]);
	});

	it('shows the outcome of the last check', () => {
		const { getByTestId } = renderComponent({
			props: {
				schedule: schedule({ lastOutcome: 'skipped-over-cap', lastRunAt: '2026-12-14T09:00:00Z' }),
				disabledReason: null,
			},
		});

		expect(getByTestId('agent-quality-check-status').textContent).toContain(
			'it would cost more than the cap',
		);
	});

	it('does not save a cap before checks are turned on the first time', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { schedule: null, disabledReason: null },
		});

		const input = getByTestId('agent-quality-check-cap').querySelector('input');
		if (!input) throw new Error('no cap input');
		await fireEvent.update(input, '20');
		await fireEvent.blur(input);

		expect(emitted('save')).toBeUndefined();
	});

	it('shows the saved cap again when it is reset', async () => {
		// The panel calls `resetCap` after the server refused a new cap.
		const Host = defineComponent({
			components: { AgentQualityCheckSchedule },
			setup: () => ({ form: ref<{ resetCap: () => void }>(), saved: schedule({ spendCapUsd: 5 }) }),
			template: `<div>
				<AgentQualityCheckSchedule ref="form" :schedule="saved" :disabled-reason="null" />
				<button data-test-id="reset" @click="form?.resetCap()" />
			</div>`,
		});
		const { getByTestId } = createComponentRenderer(Host, {
			global: { stubs: { N8nSelect2: SelectStub, Select: SelectStub } },
		})();
		const input = getByTestId('agent-quality-check-cap').querySelector('input');
		if (!input) throw new Error('no cap input');
		await fireEvent.update(input, '1');
		await fireEvent.blur(input);

		await fireEvent.click(getByTestId('reset'));

		expect(input.value).toBe('5.00');
	});

	it('is read-only for a user who cannot change the agent', () => {
		const { getByTestId } = renderComponent({
			props: { schedule: schedule(), disabledReason: null, readOnly: true },
		});

		expect(getByTestId('agent-quality-check-cadence')).toBeDisabled();
		expect(getByTestId('agent-quality-check-cap').querySelector('input')).toBeDisabled();
	});

	it('cannot be changed when a reason is given', () => {
		const { getByTestId } = renderComponent({
			props: { schedule: null, disabledReason: 'Publish the agent to schedule checks.' },
		});

		expect(getByTestId('agent-quality-check-cadence')).toBeDisabled();
		expect(getByTestId('agent-quality-check-schedule').textContent).toContain(
			'Publish the agent to schedule checks.',
		);
	});
});
