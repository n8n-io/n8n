import { createTestingPinia } from '@pinia/testing';
import { ResponseError } from '@n8n/rest-api-client';
import { flushPromises } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';
import { WorkflowDocumentStoreKey } from '@/app/constants/injectionKeys';
import { createComponentRenderer } from '@/__tests__/render';
import { createTestWorkflow } from '@/__tests__/mocks';
import type { WorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useWorkflowsStore } from '@/app/stores/workflows.store';
import WorkflowCanvasHostBody from './WorkflowCanvasHostBody.vue';

type LoadFailure = { error: unknown; workflowId: string };

const loadFailure = vi.hoisted(() => ({ value: undefined as LoadFailure | undefined }));
const documentStoreRef = vi.hoisted(() => ({
	value: undefined as { value: unknown } | undefined,
}));
const documentStoreOnChildUnmount = vi.hoisted(() => ({ value: undefined as unknown }));
const loadCompleted = vi.hoisted(() => ({ value: true }));

vi.mock('@/app/composables/useWorkflowInitialization', async (importOriginal) => {
	const { useWorkflowInitialization } =
		await importOriginal<typeof import('@/app/composables/useWorkflowInitialization')>();
	const { ref } = await import('vue');
	return {
		useWorkflowInitialization: (options: {
			onLoadError?: (error: unknown, workflowId: string) => void;
		}) => ({
			...useWorkflowInitialization(options),
			isLoading: ref(false),
			initializeData: vi.fn(),
			initializeWorkflow: vi.fn(async () => {
				const failure = loadFailure.value;
				if (failure) options.onLoadError?.(failure.error, failure.workflowId);
				return loadCompleted.value;
			}),
			cleanup: vi.fn(() => {
				if (documentStoreRef.value) documentStoreRef.value.value = null;
			}),
		}),
	};
});
const pushConnection = vi.hoisted(() => ({ initialize: vi.fn(), terminate: vi.fn() }));

vi.mock('@/app/composables/usePushConnection', () => ({
	usePushConnection: () => pushConnection,
}));
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({}),
}));
vi.mock('@/app/components/MainHeader/MainHeader.vue', async () => {
	const { h } = await import('vue');
	return { default: { render: () => h('div', { 'data-test-id': 'main-header' }) } };
});
vi.mock('@/app/views/NodeView.vue', async () => {
	const { defineComponent, h, inject, onBeforeUnmount } = await import('vue');
	const { WorkflowDocumentStoreKey } = await import('@/app/constants/injectionKeys');
	return {
		default: defineComponent({
			setup() {
				const store = inject(WorkflowDocumentStoreKey);
				onBeforeUnmount(() => {
					documentStoreOnChildUnmount.value = store?.value;
				});
				return () => h('div', { 'data-test-id': 'node-view-stub' });
			},
		}),
	};
});
vi.mock('@/features/execution/logs/components/LogsPanel.vue', async () => {
	const { h } = await import('vue');
	return { default: { render: () => h('div', { 'data-test-id': 'logs-panel' }) } };
});

const renderComponent = createComponentRenderer(WorkflowCanvasHostBody, {
	props: { workflowId: 'wf-1', refreshKey: 0 },
});

async function renderHost(failure?: LoadFailure) {
	loadFailure.value = failure;
	const result = renderComponent({ pinia: createTestingPinia() });
	await flushPromises();
	return result;
}

describe('WorkflowCanvasHostBody', () => {
	it('shows the access message in place of the canvas when the load is forbidden', async () => {
		const { getByTestId, getByText, emitted } = await renderHost({
			error: new ResponseError('Forbidden', { httpStatusCode: 403 }),
			workflowId: 'wf-1',
		});

		expect(getByTestId('workflow-canvas-host-error')).toBeInTheDocument();
		expect(getByText('You need access')).toBeInTheDocument();
		expect(emitted('workflow-loaded')).toBeUndefined();
	});

	it('shows the not-found message without a link that leaves the page', async () => {
		const { getByText, queryByText } = await renderHost({
			error: new ResponseError('Not Found', { httpStatusCode: 404 }),
			workflowId: 'wf-1',
		});

		expect(getByText('Workflow not found')).toBeInTheDocument();
		expect(queryByText('Go to overview')).not.toBeInTheDocument();
	});

	it.each([
		{ initialWorkflowSaved: true, expected: true },
		{ initialWorkflowSaved: false, expected: undefined },
	])(
		'marks a hand-off workflow as saved only when the server has it (saved: $initialWorkflowSaved)',
		async ({ initialWorkflowSaved, expected }) => {
			loadFailure.value = undefined;
			const store = shallowRef<WorkflowDocumentStore | null>(null);
			renderComponent({
				pinia: createTestingPinia({ stubActions: false }),
				global: { provide: { [WorkflowDocumentStoreKey as symbol]: store } },
				props: {
					initialWorkflow: createTestWorkflow({ id: 'wf-1', name: 'Hand-off', versionId: '' }),
					initialWorkflowSaved,
				},
			});
			await flushPromises();

			expect(store.value).toMatchObject({ name: 'Hand-off', hydrated: true });
			expect(useWorkflowsStore().isWorkflowSaved['wf-1']).toBe(expected);
		},
	);

	it('ignores a failed load of a workflow that is no longer open', async () => {
		const { queryByTestId, emitted } = await renderHost({
			error: new ResponseError('Forbidden', { httpStatusCode: 403 }),
			workflowId: 'wf-previous',
		});

		expect(queryByTestId('workflow-canvas-host-error')).not.toBeInTheDocument();
		expect(emitted('workflow-loaded')).toEqual([['wf-1']]);
	});

	it('does not emit workflow-loaded when a newer load replaces the run', async () => {
		loadCompleted.value = false;

		const { emitted } = await renderHost();

		expect(emitted('workflow-loaded')).toBeUndefined();
		loadCompleted.value = true;
	});

	describe('minimal chrome', () => {
		const renderMinimalChrome = createComponentRenderer(WorkflowCanvasHostBody, {
			props: { workflowId: 'wf-1', refreshKey: 0, minimalChrome: true },
			slots: { header: '<div data-test-id="minimal-chrome" />' },
		});

		it('renders the header slot without the editor header or logs panel', async () => {
			loadFailure.value = undefined;
			const { getByTestId, queryByTestId } = renderMinimalChrome({ pinia: createTestingPinia() });
			await flushPromises();

			expect(getByTestId('minimal-chrome')).toBeInTheDocument();
			expect(queryByTestId('main-header')).not.toBeInTheDocument();
			expect(queryByTestId('logs-panel')).not.toBeInTheDocument();
		});

		it('initializes the push connection once and terminates it on unmount', async () => {
			pushConnection.initialize.mockClear();
			pushConnection.terminate.mockClear();
			loadFailure.value = undefined;
			const { unmount } = renderMinimalChrome({ pinia: createTestingPinia() });
			await flushPromises();

			expect(pushConnection.initialize).toHaveBeenCalledTimes(1);

			unmount();

			expect(pushConnection.terminate).toHaveBeenCalledTimes(1);
		});

		it('leaves push initialization to the editor header without minimal chrome', async () => {
			pushConnection.initialize.mockClear();
			const { getByTestId } = await renderHost();

			expect(getByTestId('main-header')).toBeInTheDocument();
			expect(getByTestId('logs-panel')).toBeInTheDocument();
			expect(pushConnection.initialize).not.toHaveBeenCalled();
		});
	});

	it('keeps the workflow document injected until child teardown completes', async () => {
		const documentStore = { documentId: 'wf-1' };
		const store = shallowRef<unknown>(documentStore);
		documentStoreRef.value = store;
		documentStoreOnChildUnmount.value = undefined;
		loadFailure.value = undefined;

		const { getByTestId, unmount } = renderComponent({
			pinia: createTestingPinia(),
			global: { provide: { [WorkflowDocumentStoreKey as symbol]: store } },
		});
		await flushPromises();
		expect(getByTestId('node-view-stub')).toBeInTheDocument();

		unmount();

		expect(documentStoreOnChildUnmount.value).toBe(documentStore);
		expect(store.value).toBeNull();
		documentStoreRef.value = undefined;
	});
});
