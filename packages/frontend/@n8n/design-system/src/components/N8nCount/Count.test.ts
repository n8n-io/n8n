import { render } from '@testing-library/vue';

import N8nCount from './Count.vue';

describe('N8nCount', () => {
	it('shows the count', () => {
		const { getByText } = render(N8nCount, { props: { count: 12 } });

		expect(getByText('12')).toHaveClass('n8n-count');
	});

	it('shows a zero count', () => {
		const { getByText } = render(N8nCount, { props: { count: 0 } });

		expect(getByText('0')).toBeInTheDocument();
	});
});
