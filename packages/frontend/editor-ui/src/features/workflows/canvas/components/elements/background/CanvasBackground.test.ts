import { createComponentRenderer } from '@/__tests__/render';
import CanvasBackground from './CanvasBackground.vue';
import { withVueFlowProvider } from '@/features/workflows/canvas/__tests__/utils';

const renderComponent = createComponentRenderer(withVueFlowProvider(CanvasBackground));

describe('CanvasBackground', () => {
	it('should render the background with the correct gap', () => {
		const { getByTestId, html } = renderComponent({
			props: { striped: false, viewport: { x: 0, y: 0, zoom: 1 } },
		});
		const background = getByTestId('canvas-background');

		expect(background).toBeInTheDocument();
		expect(html()).toMatchSnapshot();
	});

	it('should place the dots where Vue Flow 1 placed them', () => {
		const { container } = renderComponent({
			props: { striped: false, viewport: { x: 0, y: 0, zoom: 1 } },
		});

		// Vue Flow 1 moved the pattern 1px more than half a grid step
		expect(container.querySelector('pattern')).toHaveAttribute(
			'patternTransform',
			'translate(-9,-9)',
		);
	});

	it('should place the dots where Vue Flow 1 placed them at another zoom', () => {
		const viewport = { x: 0, y: 0, zoom: 2 };
		const { container } = createComponentRenderer(
			withVueFlowProvider(CanvasBackground, { defaultViewport: viewport }),
		)({ props: { striped: false, viewport } });

		// Half a grid step at this zoom is 16px, and Vue Flow 1 moved the pattern 1px more
		expect(container.querySelector('pattern')).toHaveAttribute(
			'patternTransform',
			'translate(-17,-17)',
		);
	});

	it('should render the striped pattern when striped is true', () => {
		const { getByTestId } = renderComponent({
			props: { striped: true, viewport: { x: 0, y: 0, zoom: 1 } },
		});
		const pattern = getByTestId('canvas-background-striped-pattern');

		expect(pattern).toBeInTheDocument();
	});

	it('should keep the striped pattern in sync with the viewport', () => {
		const { getByTestId } = renderComponent({
			props: { striped: true, viewport: { x: 45, y: 70, zoom: 1.5 } },
		});
		const pattern = getByTestId('canvas-background-striped-pattern');

		expect(pattern).toHaveAttribute(
			'patternTransform',
			'translate(45,70) scale(1.5) rotate(135) translate(-10,-10)',
		);
	});

	it('should not render the striped pattern when striped is false', () => {
		const { getByTestId } = renderComponent({
			props: { striped: false, viewport: { x: 0, y: 0, zoom: 1 } },
		});

		expect(() => getByTestId('canvas-background-striped-pattern')).toThrow();
	});
});
