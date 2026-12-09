import { render, screen } from '@testing-library/vue';

import N8nVisuallyHidden from './VisuallyHidden.vue';

const hiddenStyle = {
	position: 'absolute',
	width: '1px',
	height: '1px',
	overflow: 'hidden',
	clipPath: 'inset(50%)',
};

describe('N8nVisuallyHidden', function describeVisuallyHidden() {
	it('keeps its text available to screen readers', function testAccessibleText() {
		render({
			components: { N8nVisuallyHidden },
			template: '<button>Pull <N8nVisuallyHidden>changes</N8nVisuallyHidden></button>',
		});

		expect(screen.getByRole('button', { name: 'Pull changes' })).toBeInTheDocument();
		expect(screen.getByText('changes').closest('[aria-hidden="true"]')).toBeNull();
	});

	it('hides its text visually in a span', function testDefaultElement() {
		render(N8nVisuallyHidden, { slots: { default: 'Done' } });

		const element = screen.getByText('Done');
		expect(element.tagName).toBe('SPAN');
		expect(element).toHaveStyle(hiddenStyle);
	});

	it('passes attributes to the rendered element', function testAttributes() {
		render(N8nVisuallyHidden, {
			attrs: { id: 'pull-reason' },
			slots: { default: 'No permission' },
		});

		expect(screen.getByText('No permission')).toHaveAttribute('id', 'pull-reason');
	});

	it('hides the child without a wrapper when asChild is set', function testAsChild() {
		const { container } = render({
			components: { N8nVisuallyHidden },
			template: '<N8nVisuallyHidden as-child><h3 class="title">Settings</h3></N8nVisuallyHidden>',
		});

		const heading = screen.getByRole('heading', { name: 'Settings' });
		expect(container.firstElementChild).toBe(heading);
		expect(heading).toHaveClass('title');
		expect(heading).toHaveStyle(hiddenStyle);
	});
});
