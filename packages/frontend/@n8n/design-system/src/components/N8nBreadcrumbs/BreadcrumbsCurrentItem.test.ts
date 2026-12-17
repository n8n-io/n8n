import { createComponentRenderer } from '../../__tests__/render';
import BreadcrumbsCurrentItem from './BreadcrumbsCurrentItem.vue';

const renderComponent = createComponentRenderer(BreadcrumbsCurrentItem);

describe('N8nBreadcrumbsCurrentItem', () => {
	it('renders the separator before the slot content', () => {
		const { getByTestId, getByText } = renderComponent({
			slots: { default: '<span>Current name</span>' },
		});

		const separator = getByTestId('breadcrumbs-current-item-separator');
		expect(separator).toHaveTextContent('/');
		expect(separator).toHaveAttribute('aria-hidden', 'true');
		expect(separator.compareDocumentPosition(getByText('Current name'))).toBe(
			Node.DOCUMENT_POSITION_FOLLOWING,
		);
	});

	it('renders a custom separator', () => {
		const { getByTestId } = renderComponent({
			props: { separator: '>' },
			slots: { default: '<span>Current name</span>' },
		});

		expect(getByTestId('breadcrumbs-current-item-separator')).toHaveTextContent('>');
	});

	it('adds separatorClass to the separator', () => {
		const { getByTestId } = renderComponent({
			props: { separatorClass: 'custom-separator' },
			slots: { default: '<span>Current name</span>' },
		});

		expect(getByTestId('breadcrumbs-current-item-separator')).toHaveClass('custom-separator');
	});

	it('does not render the separator when showSeparator is false', () => {
		const { queryByTestId, getByText } = renderComponent({
			props: { showSeparator: false },
			slots: { default: '<span>Current name</span>' },
		});

		expect(queryByTestId('breadcrumbs-current-item-separator')).not.toBeInTheDocument();
		expect(getByText('Current name')).toBeInTheDocument();
	});
});
