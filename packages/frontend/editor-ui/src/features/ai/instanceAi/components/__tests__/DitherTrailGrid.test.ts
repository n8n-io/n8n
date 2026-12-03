import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createComponentRenderer } from '@/__tests__/render';
import DitherTrailGrid from '@/features/ai/instanceAi/components/DitherTrailGrid.vue';

const renderComponent = createComponentRenderer(DitherTrailGrid);

function createMockContext2D() {
	return {
		fillStyle: '',
		globalAlpha: 1,
		clearRect: vi.fn(),
		save: vi.fn(),
		restore: vi.fn(),
		scale: vi.fn(),
		fillRect: vi.fn(),
		getImageData: vi.fn((_sx: number, _sy: number, sw: number, sh: number) => {
			if (sw <= 0 || sh <= 0) {
				throw new DOMException(
					`Failed to execute 'getImageData' on 'CanvasRenderingContext2D': The source ${sw <= 0 ? 'width' : 'height'} is 0.`,
					'IndexSizeError',
				);
			}
			return { data: new Uint8ClampedArray(sw * sh * 4) };
		}),
		putImageData: vi.fn(),
	};
}

describe('DitherTrailGrid', () => {
	let mockContext: ReturnType<typeof createMockContext2D>;
	let resizeCallback: ResizeObserverCallback | undefined;
	let mockClientWidth = 0;
	let mockClientHeight = 0;

	beforeEach(() => {
		mockContext = createMockContext2D();
		resizeCallback = undefined;
		mockClientWidth = 0;
		mockClientHeight = 0;

		vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
			() => mockContext as unknown as CanvasRenderingContext2D,
		);
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => mockClientWidth);
		vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(
			() => mockClientHeight,
		);

		vi.stubGlobal(
			'ResizeObserver',
			class MockResizeObserver {
				constructor(callback: ResizeObserverCallback) {
					resizeCallback = callback;
				}
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		);

		vi.stubGlobal(
			'matchMedia',
			vi.fn().mockReturnValue({
				matches: false,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
			}),
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('does not throw IndexSizeError when mounted with 0x0 canvas dimensions', () => {
		const { unmount } = renderComponent();

		expect(mockContext.getImageData).not.toHaveBeenCalled();
		expect(mockContext.putImageData).not.toHaveBeenCalled();
		unmount();
	});

	it('does not call getImageData when only one canvas dimension is zero', () => {
		mockClientWidth = 320;
		mockClientHeight = 0;

		const { unmount } = renderComponent();

		expect(mockContext.getImageData).not.toHaveBeenCalled();
		unmount();
	});

	it('draws after resizing to non-zero dimensions and skips drawing when collapsed back to 0x0', () => {
		const { unmount } = renderComponent();

		expect(mockContext.getImageData).not.toHaveBeenCalled();

		mockClientWidth = 80;
		mockClientHeight = 40;
		resizeCallback?.([], {} as ResizeObserver);

		expect(mockContext.getImageData).toHaveBeenCalledWith(0, 0, 20, 10);
		expect(mockContext.putImageData).toHaveBeenCalledTimes(1);

		mockContext.getImageData.mockClear();
		mockClientWidth = 0;
		mockClientHeight = 0;
		expect(() => resizeCallback?.([], {} as ResizeObserver)).not.toThrow();
		expect(mockContext.getImageData).not.toHaveBeenCalled();
		unmount();
	});
});
