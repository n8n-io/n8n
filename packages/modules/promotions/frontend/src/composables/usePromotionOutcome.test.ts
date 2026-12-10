import { setNotify, useToast } from '@n8n/composables/useToast';
import { capabilities, capabilityRegistry, type ProjectContext } from '@n8n/frontend-module-sdk';
import { render } from '@testing-library/vue';
import { mock } from 'vitest-mock-extended';
import { defineComponent, isVNode } from 'vue';

import { promoted } from '../__tests__/bindings.fixtures';
import { usePromotionOutcome } from './usePromotionOutcome';

vi.mock('vue-router', () => ({
	useRoute: () => ({ name: '', params: {} }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: vi.fn() }),
}));

const COMMIT_SHA = 'a'.repeat(40);

describe('usePromotionOutcome', () => {
	const handle = { close: vi.fn() };
	const notify = vi.fn((_options: Record<string, unknown>) => handle);

	beforeEach(() => {
		vi.clearAllMocks();
		setNotify(notify);
		capabilityRegistry.provide(capabilities.projectContext, mock<ProjectContext>());
	});

	afterEach(() => {
		useToast().clearAllStickyNotifications();
		capabilityRegistry.clear();
	});

	it('auto-dismisses the success toast when promoting directly to a branch', () => {
		const { showPromoted } = usePromotionOutcome();

		showPromoted(
			'project-1',
			promoted({
				git: { branchName: 'main', commitSha: COMMIT_SHA },
			}),
		);

		expect(notify).toHaveBeenCalledTimes(1);
		const [options] = notify.mock.calls[0];
		expect(options).toMatchObject({
			title: 'Changes promoted',
			type: 'success',
			message: 'Pushed to main.',
		});
		expect(options.duration).not.toBe(0);
		expect(typeof options.duration === 'number' ? options.duration : 1).toBeGreaterThan(0);

		useToast().clearAllStickyNotifications();
		expect(handle.close).not.toHaveBeenCalled();
	});

	// Regression test for LIGO-1652: the promote result success toast stays open until the user closes it.
	it('auto-dismisses the success toast when a merge request is opened', () => {
		const { showPromoted } = usePromotionOutcome();

		showPromoted(
			'project-1',
			promoted({
				git: { branchName: 'promotion/project-1', commitSha: COMMIT_SHA },
				// eslint-disable-next-line id-denylist -- the merge request number of the API
				review: { reviewId: 'review-1', number: 3, webUrl: 'https://gitlab.example/mr/3' },
			}),
		);

		expect(notify).toHaveBeenCalledTimes(1);
		const [options] = notify.mock.calls[0];
		expect(options).toMatchObject({
			title: 'Changes promoted',
			type: 'success',
		});

		const { message } = options;
		expect(isVNode(message)).toBe(true);
		const toast = render(defineComponent({ render: () => (isVNode(message) ? message : null) }));
		expect(toast.getByRole('link', { name: 'merge request' })).toHaveAttribute(
			'href',
			'https://gitlab.example/mr/3',
		);

		// `duration: 0` turns off ElNotification auto-dismiss and keeps the toast open until closed.
		expect(options.duration).not.toBe(0);
		expect(typeof options.duration === 'number' ? options.duration : 1).toBeGreaterThan(0);

		useToast().clearAllStickyNotifications();
		expect(handle.close).not.toHaveBeenCalled();
	});

	it.each([
		{
			name: 'without a merge request',
			review: undefined,
			expectedText: 'Pushed to promotion/project-1.',
		},
		{
			name: 'with a merge request',
			// eslint-disable-next-line id-denylist -- the merge request number of the API
			review: { reviewId: 'review-1', number: 3, webUrl: 'https://gitlab.example/mr/3' },
			expectedText: 'A merge request was opened.',
		},
	])(
		'keeps the warning toast open when promotion returns warnings $name',
		({ review, expectedText }) => {
			const { showPromoted } = usePromotionOutcome();

			showPromoted(
				'project-1',
				promoted({
					git: { branchName: 'promotion/project-1', commitSha: COMMIT_SHA },
					...(review && { review }),
					warnings: [{ message: 'No merge request was opened.' }],
				}),
			);

			expect(notify).toHaveBeenCalledTimes(1);
			const [options] = notify.mock.calls[0];
			expect(options).toMatchObject({
				title: 'Changes promoted',
				type: 'warning',
				duration: 0,
			});

			const { message } = options;
			expect(isVNode(message)).toBe(true);
			const toast = render(defineComponent({ render: () => (isVNode(message) ? message : null) }));
			expect(toast.container).toHaveTextContent(expectedText);
			expect(toast.getByText('No merge request was opened.')).toBeInTheDocument();

			useToast().clearAllStickyNotifications();
			expect(handle.close).toHaveBeenCalledTimes(1);
		},
	);
});
