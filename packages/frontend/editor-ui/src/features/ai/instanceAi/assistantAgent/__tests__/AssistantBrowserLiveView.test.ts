import { createTestingPinia } from '@pinia/testing';
import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';

import AssistantBrowserLiveView from '../AssistantBrowserLiveView.vue';

const renderComponent = createComponentRenderer(AssistantBrowserLiveView, {
	pinia: createTestingPinia(),
});

const PLACEHOLDER = 'assistant-browser-live-view-placeholder';
const FRAME = 'assistant-browser-live-view-frame';

describe('AssistantBrowserLiveView', () => {
	it.each([
		['has no view yet', undefined],
		['is starting', { status: 'starting' as const }],
	])('shows the opening placeholder and no frame while the browser %s', (_, view) => {
		const { getByTestId, queryByTestId } = renderComponent({ props: { jobId: 'job-1', view } });

		expect(getByTestId(PLACEHOLDER).textContent).toContain('Opening the browser…');
		expect(queryByTestId(FRAME)).toBeNull();
	});

	it('shows the disconnected placeholder when the browser closed', () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: { jobId: 'job-1', view: { status: 'closed', reason: 'idleTimeout' } },
		});

		expect(getByTestId(PLACEHOLDER).textContent).toContain('The browser closed');
		expect(queryByTestId(FRAME)).toBeNull();
	});

	it('keeps the placeholder over a live frame until the frame loads', async () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: {
				jobId: 'job-1',
				view: { status: 'live', liveViewUrl: 'https://live.example.com/1' },
			},
		});

		const frame = getByTestId(FRAME);
		expect(frame.classList.contains('ph-no-capture')).toBe(true);
		expect(frame.getAttribute('data-cloud-browser-task-id')).toBe('job-1');
		expect(queryByTestId(PLACEHOLDER)).not.toBeNull();

		await fireEvent.load(frame);

		expect(queryByTestId(PLACEHOLDER)).toBeNull();
	});

	it('shows the placeholder again when the live view link changes', async () => {
		const { getByTestId, queryByTestId, rerender } = renderComponent({
			props: {
				jobId: 'job-1',
				view: { status: 'live', liveViewUrl: 'https://live.example.com/1' },
			},
		});
		await fireEvent.load(getByTestId(FRAME));
		expect(queryByTestId(PLACEHOLDER)).toBeNull();

		await rerender({
			jobId: 'job-1',
			view: { status: 'live', liveViewUrl: 'https://live.example.com/2' },
		});

		expect(queryByTestId(PLACEHOLDER)).not.toBeNull();
	});
});
