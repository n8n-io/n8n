import userEvent from '@testing-library/user-event';
import { render } from '@testing-library/vue';

import N8nIconButton from './IconButton.vue';

describe('N8nIconButton', () => {
	it('renders the icon prop as an icon-only button when no icon slot is provided', () => {
		const { container, getByRole } = render(N8nIconButton, {
			props: { icon: 'plus' },
			attrs: { 'aria-label': 'Add item' },
		});

		const button = getByRole('button', { name: 'Add item' });
		expect(button).toHaveAttribute('data-icon-only', 'true');
		expect(container.querySelector('svg[data-icon="plus"]')).toBeInTheDocument();
	});

	it('renders a custom icon slot without an icon prop', () => {
		const { getByRole, getByTestId } = render(N8nIconButton, {
			attrs: { 'aria-label': 'Mark as gold' },
			slots: {
				icon: '<svg data-test-id="custom-svg" aria-hidden="true"></svg>',
			},
		});

		const button = getByRole('button', { name: 'Mark as gold' });
		expect(button).toHaveAttribute('data-icon-only', 'true');
		expect(getByTestId('custom-svg')).toBeInTheDocument();
	});

	it('prefers the icon slot over the icon prop when both are provided', () => {
		const { container, getByTestId } = render(N8nIconButton, {
			props: { icon: 'plus' },
			attrs: { 'aria-label': 'Custom action' },
			slots: {
				icon: '<svg data-test-id="custom-svg" aria-hidden="true"></svg>',
			},
		});

		expect(getByTestId('custom-svg')).toBeInTheDocument();
		expect(container.querySelector('svg[data-icon="plus"]')).not.toBeInTheDocument();
	});

	it('forwards click events once and passes attributes to the button', async () => {
		const user = userEvent.setup();
		const onClick = vi.fn();
		const { getByRole } = render(N8nIconButton, {
			props: { variant: 'ghost', size: 'small' },
			attrs: {
				'aria-label': 'Toggle gold',
				'aria-pressed': 'true',
				'data-test-id': 'gold-btn',
				onClick,
			},
			slots: {
				icon: '<svg aria-hidden="true"></svg>',
			},
		});

		const button = getByRole('button', { name: 'Toggle gold' });
		expect(button).toHaveAttribute('aria-pressed', 'true');
		expect(button).toHaveAttribute('data-test-id', 'gold-btn');

		await user.click(button);
		expect(onClick).toHaveBeenCalledOnce();
	});
});
