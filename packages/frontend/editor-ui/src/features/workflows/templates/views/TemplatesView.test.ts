import { createComponentRenderer } from '@/__tests__/render';
import TemplatesView from './TemplatesView.vue';

const renderComponent = createComponentRenderer(TemplatesView, {
	global: {
		stubs: {
			GoBackButton: {
				template: '<button data-test-id="go-back-button">Back</button>',
			},
		},
	},
});

describe('TemplatesView', () => {
	it('renders the header slot when goBackEnabled is false', () => {
		const { getByText, queryByTestId } = renderComponent({
			props: {
				goBackEnabled: false,
			},
			slots: {
				header: '<h1>Templates</h1>',
				content: '<div>Template list</div>',
			},
		});

		expect(getByText('Templates')).toBeInTheDocument();
		expect(getByText('Template list')).toBeInTheDocument();
		expect(queryByTestId('go-back-button')).not.toBeInTheDocument();
	});

	it('renders GoBackButton and header slot when goBackEnabled is true', () => {
		const { getByText, getByTestId } = renderComponent({
			props: {
				goBackEnabled: true,
			},
			slots: {
				header: '<h1>Collection</h1>',
				content: '<div>Collection body</div>',
			},
		});

		expect(getByTestId('go-back-button')).toBeInTheDocument();
		expect(getByText('Collection')).toBeInTheDocument();
		expect(getByText('Collection body')).toBeInTheDocument();
	});

	it('renders GoBackButton when goBackEnabled is true without a header slot', () => {
		const { getByTestId, getByText } = renderComponent({
			props: {
				goBackEnabled: true,
			},
			slots: {
				content: '<div>Content only</div>',
			},
		});

		expect(getByTestId('go-back-button')).toBeInTheDocument();
		expect(getByText('Content only')).toBeInTheDocument();
	});

	it('omits the header wrapper when goBackEnabled is false and no header slot is provided', () => {
		const { container, getByText, queryByTestId } = renderComponent({
			props: {
				goBackEnabled: false,
				fullWidth: true,
			},
			slots: {
				content: '<div>Full width preview</div>',
			},
		});

		expect(getByText('Full width preview')).toBeInTheDocument();
		expect(queryByTestId('go-back-button')).not.toBeInTheDocument();
		const containerDiv = container.firstElementChild?.firstElementChild;
		expect(containerDiv?.children).toHaveLength(1);
	});
});
