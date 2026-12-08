import { createComponentRenderer } from '@n8n/frontend-test-utils';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { fireEvent } from '@testing-library/vue';
import { describe, it, expect, vi } from 'vitest';

import WontExecuteFilter from './WontExecuteFilter.vue';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const renderComponent = createComponentRenderer(WontExecuteFilter);

describe('WontExecuteFilter', () => {
	it('checks every cause when the parent is checked', async () => {
		const { getByTestId, emitted } = renderComponent({ props: { modelValue: [] } });

		await fireEvent.click(getByTestId('wont-execute-filter-all'));

		expect(emitted('update:modelValue')).toEqual([[['restrictedNode']]]);
	});

	it('clears every cause when the checked parent is unchecked', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { modelValue: ['restrictedNode'] },
		});

		expect(getByTestId('wont-execute-filter-all')).toHaveAttribute('data-state', 'checked');
		await fireEvent.click(getByTestId('wont-execute-filter-all'));

		expect(emitted('update:modelValue')).toEqual([[[]]]);
	});

	it('toggles one cause', async () => {
		const { getByTestId, emitted } = renderComponent({
			props: { modelValue: ['restrictedNode'] },
		});

		expect(getByTestId('wont-execute-filter-restrictedNode')).toHaveAttribute(
			'data-state',
			'checked',
		);
		await fireEvent.click(getByTestId('wont-execute-filter-restrictedNode'));

		expect(emitted('update:modelValue')).toEqual([[[]]]);
	});

	it('reports the causes the user selects', async () => {
		const { getByTestId } = renderComponent({ props: { modelValue: [] } });

		await fireEvent.click(getByTestId('wont-execute-filter-all'));

		expect(track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_CHANGED_WILL_NOT_EXECUTE_FILTER,
			{ selected_causes: ['restrictedNode'] },
		);
	});

	it('reports a cleared filter with no causes', async () => {
		const { getByTestId } = renderComponent({ props: { modelValue: ['restrictedNode'] } });

		await fireEvent.click(getByTestId('wont-execute-filter-restrictedNode'));

		expect(track).toHaveBeenCalledExactlyOnceWith(
			TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_CHANGED_WILL_NOT_EXECUTE_FILTER,
			{ selected_causes: [] },
		);
	});

	it('does not report a selection that it only renders', () => {
		renderComponent({ props: { modelValue: ['restrictedNode'] } });

		expect(track).not.toHaveBeenCalled();
	});

	it('labels the parent and each cause', () => {
		const { getByLabelText } = renderComponent({ props: { modelValue: [] } });

		expect(getByLabelText("Won't execute")).toBeInTheDocument();
		expect(getByLabelText('Restricted node')).toBeInTheDocument();
	});
});
