import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { createComponentRenderer } from '@/__tests__/render';
import TypesLoadErrorState from './TypesLoadErrorState.vue';

const renderComponent = createComponentRenderer(TypesLoadErrorState, {
	pinia: createTestingPinia(),
	props: { failed: { nodeTypes: true, credentialTypes: false }, retrying: false },
});

describe('TypesLoadErrorState', () => {
	it.each([
		[{ nodeTypes: true, credentialTypes: false }, "Couldn't load nodes"],
		[{ nodeTypes: false, credentialTypes: true }, "Couldn't load credential types"],
		[{ nodeTypes: true, credentialTypes: true }, "Couldn't load nodes and credential types"],
	])('names the failed loads %o in the heading', (failed, heading) => {
		const { getByText } = renderComponent({ props: { failed } });

		expect(getByText(heading, { exact: true })).toBeInTheDocument();
	});

	it('announces the error and says what to do', () => {
		const { getByRole } = renderComponent();

		expect(getByRole('alert')).toHaveTextContent(
			"The server didn't send this data. Try again in a moment.",
		);
	});

	it('emits retry when the user clicks the retry button', async () => {
		const { getByRole, emitted } = renderComponent();

		await userEvent.click(getByRole('button', { name: 'Retry' }));

		expect(emitted('retry')).toHaveLength(1);
	});

	it('shows the retry button as busy while a retry runs', () => {
		const { getByTestId } = renderComponent({ props: { retrying: true } });

		expect(getByTestId('types-load-error-retry')).toHaveAttribute('aria-busy', 'true');
	});
});
