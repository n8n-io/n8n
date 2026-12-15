import { createTestingPinia } from '@pinia/testing';
import { screen, waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { ExecutionSummary } from 'n8n-workflow';
import { defineComponent, h, inject, nextTick, ref } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import { APP_Z_INDEXES } from '@n8n/frontend-constants/z-indexes';

import { createComponentRenderer } from '@/__tests__/render';
import { useUIStore } from '@/app/stores/ui.store';
import {
	CanvasLayerDepthKey,
	EmbeddedCanvasElementKey,
	LogsPanelHostKey,
	NdvLayerKey,
} from '@/app/constants/injectionKeys';
import ExecutionPreviewDialog from './ExecutionPreviewDialog.vue';

const { hostState } = vi.hoisted(() => ({
	hostState: {
		props: undefined as Record<string, unknown> | undefined,
		injected: {} as Record<string, unknown>,
		mounts: 0,
	},
}));

const isNodeDetailsViewOpen = ref(false);

vi.mock('./ExecutionPreviewHost.vue', () => ({
	default: defineComponent({
		name: 'ExecutionPreviewHostStub',
		props: ['workflowId', 'executionId', 'source'],
		setup(props, { expose }) {
			hostState.mounts += 1;
			hostState.props = props;
			hostState.injected = {
				ndvLayer: inject(NdvLayerKey, undefined),
				embeddedCanvas: inject(EmbeddedCanvasElementKey, undefined),
				logsPanelHost: inject(LogsPanelHostKey, undefined),
				canvasLayerDepth: inject(CanvasLayerDepthKey, 0),
			};
			expose({ isNodeDetailsViewOpen });
			return () => h('div', { 'data-test-id': 'execution-preview-host' });
		},
	}),
}));

const router = createRouter({
	history: createWebHistory(),
	routes: [{ path: '/:pathMatch(.*)*', name: 'any', component: { template: '<div />' } }],
});

const execution = {
	id: '42',
	workflowId: 'wf-1',
	mode: 'manual',
	status: 'success',
	finished: true,
	createdAt: new Date('2024-01-01T10:00:00Z'),
	startedAt: new Date('2024-01-01T10:00:00Z'),
	stoppedAt: new Date('2024-01-01T10:00:02Z'),
} as ExecutionSummary;

const renderComponent = createComponentRenderer(ExecutionPreviewDialog, {
	props: {
		open: true,
		execution,
		workflowPermissions: { update: true, execute: true },
		executionPermissions: { delete: true },
	},
	global: {
		plugins: [router],
		stubs: { RouterLink: { template: '<a><slot /></a>' } },
	},
});

describe('ExecutionPreviewDialog', () => {
	beforeEach(() => {
		createTestingPinia();
		isNodeDetailsViewOpen.value = false;
	});

	it('renders the execution preview for the execution with the assistant source', async () => {
		renderComponent();

		expect(await screen.findByTestId('execution-preview-host')).toBeInTheDocument();
		expect(screen.getByTestId('execution-preview-details-42')).toBeInTheDocument();
		expect(hostState.props).toMatchObject({
			workflowId: 'wf-1',
			executionId: '42',
			source: 'assistant_artifact',
		});
	});

	it('scopes the node details view, overlays and logs panel to the dialog', async () => {
		renderComponent();
		await screen.findByTestId('execution-preview-host');

		expect(hostState.injected.ndvLayer).toEqual({
			teleportTo: 'body',
			zIndex: APP_Z_INDEXES.NDV,
		});
		expect(screen.getByTestId('execution-preview-dialog')).toHaveStyle({
			zIndex: String(APP_Z_INDEXES.CANVAS_DIALOG),
		});
		expect(APP_Z_INDEXES.CANVAS_DIALOG).toBeLessThan(APP_Z_INDEXES.NDV);
		expect(APP_Z_INDEXES.NDV).toBeLessThan(APP_Z_INDEXES.DIALOGS);
		expect(hostState.injected.embeddedCanvas).toEqual(expect.objectContaining({ value: null }));
		expect(hostState.injected.logsPanelHost).toMatchObject({
			context: 'artifact_execution_preview',
			heightStorageKey: 'N8N_EXECUTION_PREVIEW_DIALOG_LOGS_PANEL_HEIGHT',
		});
	});

	it('closes on Escape', async () => {
		const { emitted } = renderComponent();
		await screen.findByTestId('execution-preview-host');

		await userEvent.keyboard('{Escape}');

		expect(emitted('update:open')).toEqual([[false]]);
	});

	it('stays open on Escape while the node details view is open', async () => {
		const { emitted } = renderComponent();
		await screen.findByTestId('execution-preview-host');
		isNodeDetailsViewOpen.value = true;

		await userEvent.keyboard('{Escape}');

		expect(emitted('update:open')).toBeUndefined();
	});

	it('stays open on a click in the app modals element', async () => {
		const { emitted } = renderComponent();
		await screen.findByTestId('execution-preview-host');
		const modals = document.createElement('div');
		modals.id = 'app-modals';
		const ndv = document.createElement('div');
		modals.appendChild(ndv);
		document.body.appendChild(modals);

		try {
			await userEvent.click(ndv);
			await waitFor(() => expect(emitted('update:open')).toBeUndefined());
		} finally {
			modals.remove();
		}
	});

	describe('when the node details view closes', () => {
		async function openNodeDetailsViewAndFocusIt() {
			isNodeDetailsViewOpen.value = true;
			await nextTick();
			const ndvInput = document.createElement('input');
			document.body.appendChild(ndvInput);
			ndvInput.focus();
			return ndvInput;
		}

		it('returns focus to the element that had it in the dialog', async () => {
			renderComponent();
			await screen.findByTestId('execution-preview-host');
			const closeButton = screen.getByTestId('dialog-close-button');
			closeButton.focus();
			const ndvInput = await openNodeDetailsViewAndFocusIt();

			isNodeDetailsViewOpen.value = false;
			ndvInput.remove();

			await waitFor(() => expect(closeButton).toHaveFocus());
		});

		it('focuses the dialog when that element is gone', async () => {
			renderComponent();
			await screen.findByTestId('execution-preview-host');
			const temporary = document.createElement('button');
			screen.getByTestId('execution-preview-dialog-body').appendChild(temporary);
			temporary.focus();
			const ndvInput = await openNodeDetailsViewAndFocusIt();
			temporary.remove();

			isNodeDetailsViewOpen.value = false;
			ndvInput.remove();

			await waitFor(() => expect(screen.getByTestId('execution-preview-dialog')).toHaveFocus());
		});
	});

	it('closes on a click on the overlay', async () => {
		const { emitted } = renderComponent();
		await screen.findByTestId('execution-preview-host');
		const overlay = document.querySelector('[data-dialog-overlay]');
		if (!overlay) throw new Error('Dialog overlay was not rendered');

		await userEvent.click(overlay);

		await waitFor(() => expect(emitted('update:open')).toEqual([[false]]));
	});

	it('reloads the preview when the status of the execution changes', async () => {
		const { rerender } = renderComponent({
			props: { execution: { ...execution, status: 'waiting', finished: false } },
		});
		await screen.findByTestId('execution-preview-host');
		const mountsBeforeChange = hostState.mounts;

		await rerender({ execution: { ...execution, status: 'waiting', finished: false } });
		expect(hostState.mounts).toBe(mountsBeforeChange);

		await rerender({ execution });
		await waitFor(() => expect(hostState.mounts).toBe(mountsBeforeChange + 1));
	});

	describe('canvas behind the dialog', () => {
		beforeEach(() => {
			createTestingPinia({ stubActions: false });
		});

		it('covers the canvas behind while open and releases it on close', async () => {
			const uiStore = useUIStore();
			const { rerender } = renderComponent();
			await screen.findByTestId('execution-preview-host');

			expect(uiStore.canvasCoverCount).toBe(1);
			expect(hostState.injected.canvasLayerDepth).toBe(1);

			await rerender({ open: false });

			expect(uiStore.canvasCoverCount).toBe(0);
		});

		it('releases the canvas behind when it unmounts while open', async () => {
			const uiStore = useUIStore();
			const { unmount } = renderComponent();
			await screen.findByTestId('execution-preview-host');

			unmount();

			expect(uiStore.canvasCoverCount).toBe(0);
		});
	});
});
