import { render } from '@testing-library/vue';

import N8nButtonGroup from './ButtonGroup.vue';

describe('components', () => {
	describe('N8nButtonGroup', () => {
		it('should render a group with the given aria-label', () => {
			const { getByRole } = render(N8nButtonGroup, {
				attrs: { 'aria-label': 'Publish' },
				slots: { default: '<button>One</button><button>Two</button>' },
			});

			expect(getByRole('group', { name: 'Publish' })).toBeInTheDocument();
		});

		it('should render all children in order', () => {
			const { getAllByRole } = render(N8nButtonGroup, {
				slots: { default: '<button>One</button><button>Two</button><button>Three</button>' },
			});

			expect(getAllByRole('button').map((button) => button.textContent)).toEqual([
				'One',
				'Two',
				'Three',
			]);
		});

		it('should match snapshot', () => {
			const { html } = render(N8nButtonGroup, {
				attrs: { 'aria-label': 'Publish' },
				slots: { default: '<button>One</button><button>Two</button>' },
			});

			expect(html()).toMatchSnapshot();
		});
	});
});
