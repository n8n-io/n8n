import userEvent from '@testing-library/user-event';

import N8nTags from './Tags.vue';
import { createComponentRenderer } from '../../__tests__/render';

const renderComponent = createComponentRenderer(N8nTags);

const tags = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'].map((name) => ({ id: name, name }));

describe('N8nTags', () => {
	it('shows all tags when truncate is off', () => {
		const { getByText, queryByText } = renderComponent({ props: { tags, truncateAt: 2 } });

		expect(getByText('epsilon')).toBeInTheDocument();
		expect(queryByText(/more$/)).not.toBeInTheDocument();
	});

	it('shows the number of hidden tags and all tags after a click on it', async () => {
		const { getByText, queryByText, emitted } = renderComponent({
			props: { tags, truncate: true, truncateAt: 2 },
		});

		expect(queryByText('gamma')).not.toBeInTheDocument();

		await userEvent.click(getByText('+3 more'));

		expect(getByText('epsilon')).toBeInTheDocument();
		expect(queryByText('+3 more')).not.toBeInTheDocument();
		expect(emitted('expand')).toEqual([[true]]);
	});
});
