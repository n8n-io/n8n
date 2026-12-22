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

	it('clamps the description of a locked row to the line limit', () => {
		const { getByTestId } = renderComponent({
			props: { lockReason: 'Set by N8N_AI_ALLOW_MODEL_TRAINING', maxDescriptionLines: 3 },
		});

		const description = getByTestId('lockable-row-description');
		expect(description.className).toMatch(/clamped/);
		expect(description.style.getPropertyValue('--lockable-row--description-lines')).toBe('3');
	});

	it('does not clamp the description of a locked row without a line limit', () => {
		const { getByTestId } = renderComponent({
			props: { lockReason: 'Set by N8N_AI_ALLOW_MODEL_TRAINING' },
		});

		const description = getByTestId('lockable-row-description');
		expect(description.className).not.toMatch(/clamped/);
		expect(description.style.getPropertyValue('--lockable-row--description-lines')).toBe('');
	});

	it('shows a Preview badge and a docs link without a lock reason', () => {
		const { getByText, getByRole, queryByTestId } = renderComponent({
			props: { preview: true, docsUrl: 'https://docs.n8n.io/virtual-browser' },
		});

		expect(getByText('Preview')).toBeVisible();
		expect(getByRole('link', { name: /Learn more/ })).toHaveAttribute(
			'href',
			'https://docs.n8n.io/virtual-browser',
		);
		expect(queryByTestId('row-reason')).toBeNull();
	});

	// A dimmed row turns off pointer events; jsdom doesn't apply CSS, so check the class that turns them back on.
	it('keeps the docs link clickable in a dimmed row', () => {
		const { getByRole } = renderComponent({ props: { docsUrl: 'https://docs.n8n.io/x' } });

		expect(getByRole('link', { name: /Learn more/ }).className).toMatch(/docsLink/);
	});

	it('disables the switch without a reason when only disabled is set', () => {
		const { getByTestId, queryByTestId } = renderComponent({ props: { disabled: true } });

		expect(getByTestId('row-switch')).toBeDisabled();
		expect(getByTestId('row-switch')).not.toHaveAttribute('aria-describedby');
		expect(queryByTestId('row-reason')).toBeNull();
	});
});
