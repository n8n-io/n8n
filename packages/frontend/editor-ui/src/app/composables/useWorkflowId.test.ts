import { VIEWS } from '@n8n/frontend-constants/views';
import { useRouteWorkflowId, useWorkflowId } from '@/app/composables/useWorkflowId';
import { WorkflowIdKey } from '@/app/constants/injectionKeys';
import { render } from '@testing-library/vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h } from 'vue';

const route = vi.hoisted(() => ({
	name: '' as string | symbol,
	params: {} as { workflowId?: string | string[] },
}));

// `absent` simulates instantiation outside a router context, where
// `useRoute()` resolves to `undefined`.
const routeState = vi.hoisted(() => ({ absent: false }));

vi.mock('vue-router', () => ({
	useRoute: () => (routeState.absent ? undefined : route),
}));

describe('useWorkflowId', () => {
	beforeEach(() => {
		route.name = VIEWS.WORKFLOW;
		route.params = {};
	});

	it('uses the workflow route workflowId parameter', () => {
		route.params = { workflowId: 'workflow-123' };

		expect(useWorkflowId().value).toBe('workflow-123');
	});

	it('uses the first workflow route workflowId parameter when it is an array', () => {
		route.params = { workflowId: ['workflow-123', 'node-456'] };

		expect(useWorkflowId().value).toBe('workflow-123');
	});

	it('returns an empty string when the workflow route workflowId parameter is missing', () => {
		expect(useWorkflowId().value).toBe('');
	});

	it.each([VIEWS.DEMO, VIEWS.DEMO_DIFF])('uses demo for %s routes', (routeName) => {
		route.name = routeName;
		route.params = { workflowId: 'workflow-123' };

		expect(useWorkflowId().value).toBe('demo');
	});

	it('uses an injected workflow ID when provided', () => {
		route.params = { workflowId: 'route-workflow-id' };

		const TestComponent = defineComponent({
			setup() {
				const workflowId = useWorkflowId();
				return () => h('span', { 'data-test-id': 'workflow-id' }, workflowId.value);
			},
		});

		const { getByTestId } = render(TestComponent, {
			global: {
				provide: {
					[WorkflowIdKey as symbol]: computed(() => 'injected-workflow-id'),
				},
			},
		});

		expect(getByTestId('workflow-id')).toHaveTextContent('injected-workflow-id');
	});
});

describe('useRouteWorkflowId', () => {
	beforeEach(() => {
		route.name = VIEWS.WORKFLOW;
		route.params = {};
		routeState.absent = false;
	});

	it('uses the workflow route workflowId parameter', () => {
		route.params = { workflowId: 'workflow-123' };

		expect(useRouteWorkflowId().value).toBe('workflow-123');
	});

	it('uses the first workflow route workflowId parameter when it is an array', () => {
		route.params = { workflowId: ['workflow-123', 'node-456'] };

		expect(useRouteWorkflowId().value).toBe('workflow-123');
	});

	it('returns an empty string when the workflow route workflowId parameter is missing', () => {
		expect(useRouteWorkflowId().value).toBe('');
	});

	it('returns an empty string without throwing when there is no router context', () => {
		routeState.absent = true;

		const workflowId = useRouteWorkflowId();

		expect(() => workflowId.value).not.toThrow();
		expect(workflowId.value).toBe('');
	});

	it.each([VIEWS.DEMO, VIEWS.DEMO_DIFF])('uses demo for %s routes', (routeName) => {
		route.name = routeName;
		route.params = { workflowId: 'workflow-123' };

		expect(useRouteWorkflowId().value).toBe('demo');
	});

	it('ignores an injected workflow ID and always uses the route', () => {
		route.params = { workflowId: 'route-workflow-id' };

		const TestComponent = defineComponent({
			setup() {
				const workflowId = useRouteWorkflowId();
				return () => h('span', { 'data-test-id': 'workflow-id' }, workflowId.value);
			},
		});

		const { getByTestId } = render(TestComponent, {
			global: {
				provide: {
					[WorkflowIdKey as symbol]: computed(() => 'injected-workflow-id'),
				},
			},
		});

		expect(getByTestId('workflow-id')).toHaveTextContent('route-workflow-id');
	});
});
