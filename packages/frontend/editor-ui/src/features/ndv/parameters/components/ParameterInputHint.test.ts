import { renderComponent } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import ParameterInputHint from './ParameterInputHint.vue';

describe('ParameterInputHint.vue', () => {
	it('styles the hint as redacted when redacted', () => {
		const { getByTestId } = renderComponent(ParameterInputHint, {
			pinia: createTestingPinia(),
			props: {
				hint: 'Reveal data first to see value',
				redacted: true,
			},
		});

		const hint = getByTestId('parameter-input-hint').parentElement;
		expect(hint?.className).toMatch(/redacted/);
	});

	it('does not style the hint as redacted by default', () => {
		const { getByTestId } = renderComponent(ParameterInputHint, {
			pinia: createTestingPinia(),
			props: {
				hint: 'undefined',
			},
		});

		const hint = getByTestId('parameter-input-hint').parentElement;
		expect(hint?.className).not.toMatch(/redacted/);
	});

	it.each([
		{ hint: ' test', text: '\u00a0test' },
		{ hint: ' ', text: '\u00a0' },
		{ hint: '<div></div>', text: '<div></div>' },
	])('shows the text of "$hint" as it is', ({ hint, text }) => {
		const { getByTestId } = renderComponent(ParameterInputHint, {
			pinia: createTestingPinia(),
			props: { hint },
		});

		expect(getByTestId('parameter-input-hint').textContent).toBe(text);
	});
});
