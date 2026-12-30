import { N8nIcon } from '@n8n/design-system';
import { render } from '@testing-library/vue';

// The two icon paths require different Vite plugins.
describe('design-system icons', () => {
	it.each([
		['a lucide icon', 'gem'],
		['a custom svg icon', 'webhook'],
	])('renders %s', (_case, icon) => {
		const { container } = render(N8nIcon, { props: { icon } });

		expect(container.querySelector('svg')).not.toBeNull();
	});
});
