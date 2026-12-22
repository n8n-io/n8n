import { render } from '@testing-library/vue';

import N8nChatToken from './ChatToken.vue';

describe('N8nChatToken', () => {
	it('shows the label and the full name as a title', () => {
		const { getByTestId } = render(N8nChatToken, { props: { label: 'Order sync' } });

		const token = getByTestId('chat-token');
		expect(token).toHaveTextContent('Order sync');
		expect(token).toHaveAttribute('title', '@Order sync');
		expect(token.querySelector('svg, .n8n-icon')).toBeNull();
	});

	it('shows the icon of the resource kind', () => {
		const { getByTestId } = render(N8nChatToken, {
			props: { label: 'Order sync', icon: 'workflow' },
		});

		expect(getByTestId('chat-token').querySelector('[data-icon="workflow"]')).not.toBeNull();
	});

	it('shows the logo in place of the icon', () => {
		const { getByTestId } = render(N8nChatToken, {
			props: { label: 'Read web page', icon: 'wallet', iconUrl: '/logo.svg' },
		});

		const token = getByTestId('chat-token');
		expect(token.querySelector('img')).toHaveAttribute('src', '/logo.svg');
		expect(token.querySelector('[data-icon="wallet"]')).toBeNull();
		expect(token).toHaveAttribute('title', '@Read web page');
	});
});
