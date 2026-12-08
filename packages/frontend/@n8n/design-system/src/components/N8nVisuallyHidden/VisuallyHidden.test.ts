import {
	// oxlint-disable-next-line @n8n/design-system/no-direct-component-imports -- Verify patched reka-ui primitive directly
	DateFieldRoot,
	// oxlint-disable-next-line @n8n/design-system/no-direct-component-imports -- Verify patched reka-ui primitive directly
	DateRangeFieldRoot,
	// oxlint-disable-next-line @n8n/design-system/no-direct-component-imports -- Verify patched reka-ui primitive directly
	PinInputRoot,
	// oxlint-disable-next-line @n8n/design-system/no-direct-component-imports -- Verify patched reka-ui primitive directly
	TimeFieldRoot,
	VisuallyHidden,
} from 'reka-ui';

import N8nVisuallyHidden from './VisuallyHidden.vue';
import { createComponentRenderer } from '../../__tests__/render';

const renderComponent = createComponentRenderer(N8nVisuallyHidden);

describe('components/N8nVisuallyHidden', () => {
	it('renders slot content inside a visually hidden span by default', () => {
		const { getByText } = renderComponent({
			slots: {
				default: 'Done',
			},
		});

		const element = getByText('Done');
		expect(element).toBeInTheDocument();
		expect(element.tagName).toBe('SPAN');
		expect(element).toHaveStyle({
			position: 'absolute',
			width: '1px',
			height: '1px',
			overflow: 'hidden',
		});
	});

	it('renders the child element directly when asChild is true', () => {
		const { container, getByText } = renderComponent({
			props: {
				asChild: true,
			},
			slots: {
				default: '<h3>Settings</h3>',
			},
		});

		const heading = getByText('Settings');
		expect(heading.tagName).toBe('H3');
		expect(container.querySelector('span')).toBeNull();
	});

	// Regression test for DS-821: reka-ui 2.5.0 sets aria-hidden="true" by default.
	it('keeps text out of an aria-hidden subtree so screen readers can read it', () => {
		const { getByRole, getByText } = createComponentRenderer({
			components: { N8nVisuallyHidden },
			template: '<button type="button"><N8nVisuallyHidden>Done</N8nVisuallyHidden></button>',
		})({});

		const text = getByText('Done');
		expect(text).not.toHaveAttribute('aria-hidden', 'true');
		expect(text.closest('[aria-hidden="true"]')).toBeNull();
		expect(getByRole('button', { name: 'Done' })).toBeInTheDocument();
	});

	// Regression test for DS-821: asChild forwards aria-hidden="true" to the child element.
	it('keeps the child element in the accessibility tree when asChild is true', () => {
		const { getByRole } = renderComponent({
			props: {
				asChild: true,
			},
			slots: {
				default: '<h3>Settings</h3>',
			},
		});

		const heading = getByRole('heading', { level: 3, name: 'Settings' });
		expect(heading.closest('[aria-hidden="true"]')).toBeNull();
	});

	it('still hides reka-ui VisuallyHidden from screen readers when feature is fully-hidden', () => {
		const { getByText } = createComponentRenderer(VisuallyHidden)({
			props: {
				feature: 'fully-hidden',
			},
			slots: {
				default: 'Hidden input',
			},
		});

		const element = getByText('Hidden input');
		expect(element).toHaveAttribute('aria-hidden', 'true');
		expect(element).toHaveAttribute('data-hidden', '');
		expect(element).toHaveAttribute('tabindex', '-1');
	});

	it.each([
		['DateFieldRoot', DateFieldRoot],
		['DateRangeFieldRoot', DateRangeFieldRoot],
		['TimeFieldRoot', TimeFieldRoot],
		['PinInputRoot', PinInputRoot],
	])('keeps the hidden form input of reka-ui %s out of the accessibility tree', (_, Component) => {
		const { container, queryByRole } = createComponentRenderer(Component)({});

		const hiddenInput = container.querySelector('input');
		expect(hiddenInput).toBeInTheDocument();
		expect(hiddenInput).toHaveAttribute('aria-hidden', 'true');
		expect(hiddenInput).toHaveAttribute('tabindex', '-1');
		expect(queryByRole('textbox')).toBeNull();
	});
});
