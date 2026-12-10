import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createComponentRenderer } from '@/__tests__/render';
import { createRouter, createWebHistory, type RouteMeta } from 'vue-router';
import { defineComponent, h, ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import AppLayout from './AppLayout.vue';

const { mockLayout } = vi.hoisted(() => ({
	mockLayout: (testId: string) => async () => {
		const { defineComponent, h } = await import('vue');
		const { RouterView } = await import('vue-router');
		return {
			default: defineComponent({
				emits: ['mounted'],
				mounted() {
					this.$emit('mounted', this.$el);
				},
				render: () => h('div', { 'data-test-id': testId }, h(RouterView)),
			}),
		};
	},
}));

vi.mock('@/app/layouts/DefaultLayout.vue', mockLayout('default-layout'));
vi.mock('@/app/layouts/SettingsLayout.vue', mockLayout('settings-layout'));
vi.mock('@/app/layouts/WorkflowLayout.vue', mockLayout('workflow-layout'));
vi.mock('@/app/layouts/AuthLayout.vue', mockLayout('auth-layout'));
vi.mock('@/app/layouts/DemoLayout.vue', mockLayout('demo-layout'));
vi.mock('@/app/layouts/AgentChatLayout.vue', mockLayout('agent-chat-layout'));

const isStandaloneAgentChat = ref(false);
vi.mock('@/features/agents/composables/useStandaloneAgentChat', () => ({
	useStandaloneAgentChat: () => ({
		isStandaloneAgentChat,
		isStandaloneAgentChatRoute: () => isStandaloneAgentChat.value,
	}),
}));

const component = { template: '<div>Page Content</div>' };

const createTestRouter = (metaLayout?: RouteMeta['layout']) => {
	return createRouter({
		history: createWebHistory(),
		routes: [
			{
				path: '/',
				name: 'Home',
				component,
				meta: metaLayout ? ({ layout: metaLayout } satisfies RouteMeta) : {},
			},
			{
				path: '/settings',
				name: 'Settings',
				component,
				meta: { layout: 'settings' },
			},
			{
				path: '/workflow',
				name: 'Workflow',
				component,
				meta: { layout: 'workflow' },
			},
			{
				path: '/auth',
				name: 'Auth',
				component,
				meta: { layout: 'auth' },
			},
			{
				path: '/demo',
				name: 'Demo',
				component,
				meta: { layout: 'demo' },
			},
			{
				path: '/unknown',
				name: 'Unknown',
				component,
				meta: { layout: 'unknown' as unknown as RouteMeta['layout'] },
			},
		],
	});
};

const renderComponent = (router = createTestRouter()) => {
	return createComponentRenderer(AppLayout, {
		global: {
			plugins: [router],
		},
	});
};

describe('AppLayout', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		isStandaloneAgentChat.value = false;
	});

	it('renders the standalone agent chat layout instead of the app shell (n8n Chat variant C)', async () => {
		isStandaloneAgentChat.value = true;
		const router = createTestRouter();
		const { getByTestId, queryByTestId } = renderComponent(router)();
		await router.push('/');
		await flushPromises();

		expect(getByTestId('agent-chat-layout')).toBeInTheDocument();
		expect(queryByTestId('default-layout')).not.toBeInTheDocument();
	});

	it('should render the component without throwing', () => {
		const router = createTestRouter();
		expect(() => renderComponent(router)()).not.toThrow();
	});

	it('should render default layout when no layout is specified in route meta', async () => {
		const router = createTestRouter();
		const { getByTestId } = renderComponent(router)();
		await router.push('/');
		await flushPromises();

		expect(getByTestId('default-layout')).toBeInTheDocument();
	});

	it('should render settings layout when layout is "settings"', async () => {
		const router = createTestRouter();
		const { getByTestId } = renderComponent(router)();
		await router.push('/settings');
		await flushPromises();

		expect(getByTestId('settings-layout')).toBeInTheDocument();
	});

	it('should render workflow layout when layout is "workflow"', async () => {
		const router = createTestRouter();
		const { getByTestId } = renderComponent(router)();
		await router.push('/workflow');
		await flushPromises();

		expect(getByTestId('workflow-layout')).toBeInTheDocument();
	});

	it('should render auth layout when layout is "auth"', async () => {
		const router = createTestRouter();
		const { getByTestId } = renderComponent(router)();
		await router.push('/auth');
		await flushPromises();

		expect(getByTestId('auth-layout')).toBeInTheDocument();
	});

	it('should render demo layout when layout is "demo"', async () => {
		const router = createTestRouter();
		const { getByTestId } = renderComponent(router)();
		await router.push('/demo');
		await flushPromises();

		expect(getByTestId('demo-layout')).toBeInTheDocument();
	});

	it('should render default layout when an unknown layout is specified', async () => {
		const router = createTestRouter();
		const { getByTestId } = renderComponent(router)();
		await router.push('/unknown');
		await flushPromises();

		expect(getByTestId('default-layout')).toBeInTheDocument();
	});

	it('should emit mounted event on mount with layout element', async () => {
		const router = createTestRouter();
		const onMounted = vi.fn();
		renderComponent(router)({
			attrs: {
				onMounted,
			},
		});
		await router.push('/');
		await flushPromises();

		expect(onMounted).toHaveBeenCalledTimes(1);
		// The emitted value should be the layoutRef element or null
		const emittedValue = onMounted.mock.calls[0][0];
		expect(emittedValue === null || emittedValue instanceof Object).toBe(true);
	});

	it('should emit mounted event with null if layoutRef is not set', async () => {
		const router = createTestRouter();
		const onMounted = vi.fn();
		renderComponent(router)({
			attrs: {
				onMounted,
			},
		});
		await router.push('/');
		await flushPromises();

		expect(onMounted).toHaveBeenCalled();
	});

	it('should mount the target view one time on the first navigation into another layout', async () => {
		const targetSetup = vi.fn();
		const router = createTestRouter();
		router.addRoute({
			path: '/target',
			component: defineComponent({
				setup() {
					targetSetup();
					return () => h('div', { 'data-test-id': 'target-view' });
				},
			}),
			meta: { layout: 'settings' },
		});
		const { getByTestId } = renderComponent(router)();
		await router.push('/');
		await flushPromises();

		await router.push('/target');
		await flushPromises();

		expect(getByTestId('settings-layout')).toContainElement(getByTestId('target-view'));
		expect(targetSetup).toHaveBeenCalledTimes(1);
	});

	it('should render the correct layout based on current route', async () => {
		const router = createTestRouter();

		// Test default layout
		const result1 = renderComponent(router)();
		await router.push('/');
		await flushPromises();
		expect(result1.getByTestId('default-layout')).toBeInTheDocument();
		result1.unmount();

		// Test settings layout in a new instance
		const result2 = renderComponent(router)();
		await router.push('/settings');
		await flushPromises();
		expect(result2.getByTestId('settings-layout')).toBeInTheDocument();
		result2.unmount();
	});

	it('should compute the correct layout component from route meta', async () => {
		const router = createTestRouter();

		// Test default layout
		const result1 = renderComponent(router)();
		await router.push('/');
		await flushPromises();
		expect(result1.getByTestId('default-layout')).toBeInTheDocument();
		result1.unmount();

		// Test auth layout
		const result2 = renderComponent(router)();
		await router.push('/auth');
		await flushPromises();
		expect(result2.getByTestId('auth-layout')).toBeInTheDocument();
		result2.unmount();
	});
});
