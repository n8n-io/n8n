import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import { useLogsStore } from '@/app/stores/logs.store';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';
import InstanceAiLayout from './InstanceAiLayout.vue';

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: vi.fn(() => ({
		pushConnect: vi.fn(),
		pushDisconnect: vi.fn(),
	})),
}));

// The merged layout reads the thread id from the route and asks the Instance AI
// store whether an onboarding thread hides the sidebar. Neither matters here.
vi.mock('vue-router', async (importOriginal) => {
	const actual = (await importOriginal()) as object;
	return {
		...actual,
		useRoute: () => ({ params: {}, query: {}, meta: {}, name: 'instance-ai' }),
	};
});
vi.mock('@/features/ai/instanceAi/instanceAi.store', () => ({
	useInstanceAiStore: vi.fn(() => ({ isOnboardingChromeHidden: () => false })),
}));

const stubs = {
	AppSidebar: {
		template: '<div data-test-id="app-sidebar">App Sidebar</div>',
	},
	LayoutRouterView: {
		template: '<div>Assistant Content</div>',
	},
	Suspense: {
		template: '<div><slot /></div>',
	},
};

const renderComponent = createComponentRenderer(InstanceAiLayout, { global: { stubs } });

describe('InstanceAiLayout', () => {
	beforeEach(() => {
		createTestingPinia({ stubActions: false });
	});

	it('starts with the logs panel closed and keeps its own state while the user is away', () => {
		const logsStore = useLogsStore();
		// The editor left the panel open in the shared store.
		logsStore.toggleOpen(true);
		const first = renderComponent();
		expect(logsStore.isOpen).toBe(false);

		// The user opens the panel, goes to the editor and comes back.
		logsStore.toggleOpen(true);
		first.unmount();
		logsStore.toggleOpen(false);
		const second = renderComponent();
		expect(logsStore.isOpen).toBe(true);

		// The user closes it and leaves again: the closed state comes back too.
		logsStore.toggleOpen(false);
		second.unmount();
		logsStore.toggleOpen(true);
		renderComponent();
		expect(logsStore.isOpen).toBe(false);
	});

	describe('raised content panel', () => {
		const BaseLayout = {
			props: ['inset'],
			template:
				'<div data-test-id="base-layout" :data-inset="String(!!inset)"><slot name="sidebar" /><slot /></div>',
		};

		it('shows the content as a raised panel next to the sidebar, like the other pages', () => {
			const { getByTestId } = renderComponent({ global: { stubs: { ...stubs, BaseLayout } } });

			expect(getByTestId('base-layout')).toHaveAttribute('data-inset', 'true');
		});

		it('shows no raised panel while an onboarding thread hides the sidebar', () => {
			vi.mocked(useInstanceAiStore).mockReturnValueOnce({
				isOnboardingChromeHidden: () => true,
			} as unknown as ReturnType<typeof useInstanceAiStore>);
			const { getByTestId, queryByTestId } = renderComponent({
				global: { stubs: { ...stubs, BaseLayout } },
			});

			expect(queryByTestId('app-sidebar')).not.toBeInTheDocument();
			expect(getByTestId('base-layout')).toHaveAttribute('data-inset', 'false');
		});
	});
});
