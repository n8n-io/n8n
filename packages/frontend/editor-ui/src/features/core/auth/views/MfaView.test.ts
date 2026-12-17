import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import MfaView from './MfaView.vue';

const renderComponent = createComponentRenderer(MfaView, {
	props: { reportError: false, verifying: false },
});

describe('MfaView', () => {
	beforeEach(() => {
		createTestingPinia();
	});

	it('should submit the code when the last digit is typed', async () => {
		const { getByRole, emitted } = renderComponent();

		await userEvent.type(getByRole('textbox', { name: 'Two-factor code' }), '123456');

		expect(emitted('submit')).toEqual([[{ mfaCode: '123456', mfaRecoveryCode: '' }]]);
	});

	it('should lock the form while the code is verified', () => {
		const { getByRole } = renderComponent({ props: { verifying: true } });

		expect(getByRole('textbox', { name: 'Two-factor code' })).toBeDisabled();
		expect(getByRole('button', { name: 'Continue' })).toHaveAttribute('aria-busy', 'true');
		expect(getByRole('button', { name: 'Back' })).toBeDisabled();
	});

	it('should keep the code form when the recovery code link is clicked during verification', async () => {
		const { getByRole, getByTestId, emitted } = renderComponent({ props: { verifying: true } });

		await userEvent.click(getByTestId('mfa-enter-recovery-code-button'));

		expect(getByRole('textbox', { name: 'Two-factor code' })).toBeInTheDocument();
		expect(emitted('onFormChanged')).toBeUndefined();
	});

	it('should focus the field and select the code when the verification fails', async () => {
		const { getByRole, rerender } = renderComponent();
		const codeInput = getByRole<HTMLInputElement>('textbox', { name: 'Two-factor code' });
		await userEvent.type(codeInput, '123456');

		await rerender({ verifying: true });
		expect(codeInput).toBeDisabled();
		// A browser removes the focus from a disabled field. jsdom does not, so do it here.
		codeInput.blur();

		await rerender({ reportError: true, verifying: false });

		expect(codeInput).toBeEnabled();
		expect(codeInput).toHaveFocus();
		expect([codeInput.selectionStart, codeInput.selectionEnd]).toEqual([0, 6]);
	});
});
