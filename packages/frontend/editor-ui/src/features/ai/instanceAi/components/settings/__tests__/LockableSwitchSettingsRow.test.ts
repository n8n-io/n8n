import { fireEvent } from '@testing-library/vue';
import { createComponentRenderer } from '@/__tests__/render';
import LockableSwitchSettingsRow from '../LockableSwitchSettingsRow.vue';

const renderComponent = createComponentRenderer(LockableSwitchSettingsRow, {
	props: {
		title: 'Browser use',
		description: 'Let the Assistant use a browser',
		enabled: true,
		switchTestId: 'row-switch',
		reasonTestId: 'row-reason',
	},
});

describe('LockableSwitchSettingsRow', () => {
	it('lets the user change the switch when no lock reason is set', async () => {
		const { getByTestId, queryByTestId, emitted } = renderComponent();

		const toggle = getByTestId('row-switch');
		expect(toggle).toBeEnabled();
		expect(toggle).not.toHaveAttribute('aria-describedby');
		expect(queryByTestId('row-reason')).toBeNull();

		await fireEvent.click(toggle);

		expect(emitted('update:enabled')).toEqual([[false]]);
	});

	it('locks the switch and links the reason to it when a lock reason is set', () => {
		const { getByTestId } = renderComponent({
			props: { lockReason: 'Set by N8N_INSTANCE_AI_BROWSER_USE_ENABLED' },
		});

		const toggle = getByTestId('row-switch');
		const reason = getByTestId('row-reason');
		expect(toggle).toBeDisabled();
		expect(reason).toHaveTextContent('Set by N8N_INSTANCE_AI_BROWSER_USE_ENABLED');
		expect(toggle).toHaveAttribute('aria-describedby', reason.id);
	});

	it('disables the switch without a reason when only disabled is set', () => {
		const { getByTestId, queryByTestId } = renderComponent({ props: { disabled: true } });

		expect(getByTestId('row-switch')).toBeDisabled();
		expect(getByTestId('row-switch')).not.toHaveAttribute('aria-describedby');
		expect(queryByTestId('row-reason')).toBeNull();
	});
});
