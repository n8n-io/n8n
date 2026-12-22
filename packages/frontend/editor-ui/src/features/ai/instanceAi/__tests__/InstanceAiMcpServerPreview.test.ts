import { createTestingPinia } from '@pinia/testing';
import { render } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { flushPromises } from '@vue/test-utils';
import { defineComponent, h, reactive } from 'vue';
import type { ArtifactTurn } from '@/features/ai/instanceAi/artifactTurns';
import InstanceAiMcpServerPreview from '@/features/ai/instanceAi/components/InstanceAiMcpServerPreview.vue';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';

const { refresh, mounted, threadRef } = vi.hoisted(() => ({
	refresh: vi.fn(),
	mounted: vi.fn(),
	threadRef: { current: undefined as unknown },
}));

interface TestThread {
	artifactTurns: ArtifactTurn[];
	activeArtifactId: string | undefined;
	isSendingMessage: boolean;
	isStreaming: boolean;
}

let thread: TestThread;

vi.mock('@/features/ai/instanceAi/artifactThread', () => ({
	useArtifactThread: () => threadRef.current,
}));

vi.mock('@n8n/frontend-module-mcp-servers', () => ({
	loadMcpServerView: async () =>
		defineComponent({
			props: {
				artifactMode: Boolean,
				artifactProjectId: String,
				artifactServerId: String,
				selectedElementAppId: String,
			},
			emits: ['deleted', 'nameChange', 'element-selected'],
			setup(props, { expose, emit }) {
				mounted(props.artifactServerId);
				expose({ refresh });
				return () =>
					h('div', [
						h('span', { 'data-test-id': 'artifact-mode' }, String(props.artifactMode)),
						h('span', { 'data-test-id': 'server-id' }, props.artifactServerId),
						h('span', { 'data-test-id': 'project-id' }, props.artifactProjectId),
						h('span', { 'data-test-id': 'selection' }, props.selectedElementAppId),
						h('button', {
							'data-test-id': 'pick',
							onClick: () =>
								emit('element-selected', 'orders', { tagName: 'button', text: 'Save' }),
						}),
						h('button', {
							'data-test-id': 'delete-btn',
							onClick: () => emit('deleted', props.artifactServerId),
						}),
						h('button', {
							'data-test-id': 'rename-btn',
							onClick: () => emit('nameChange', 'Renamed server'),
						}),
					]);
			},
		}),
}));

const renderPreview = (
	props: { projectId: string; serverId: string; refreshKey: number } = {
		projectId: 'project-1',
		serverId: 'srv-1',
		refreshKey: 0,
	},
) =>
	render(InstanceAiMcpServerPreview, {
		props,
		global: {
			plugins: [createTestingPinia({ stubActions: false })],
			stubs: {
				AgentBuildingIndicator: { template: '<div data-test-id="building-indicator" />' },
			},
		},
	});

const liveTurn = (args: Record<string, unknown>): ArtifactTurn => ({
	id: 'turn-1',
	role: 'assistant',
	isLive: true,
	toolCalls: [
		{
			toolCallId: 'tc-1',
			toolName: 'custom-mcp-servers',
			args,
			result: undefined,
			isLoading: true,
		},
	],
});

describe('InstanceAiMcpServerPreview', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		thread = reactive<TestThread>({
			artifactTurns: [],
			activeArtifactId: undefined,
			isSendingMessage: false,
			isStreaming: false,
		});
		threadRef.current = thread;
	});

	it('renders the server view in artifact mode and refreshes in place on refreshKey change', async () => {
		const { rerender, getByTestId } = renderPreview();
		await flushPromises();

		expect(getByTestId('artifact-mode')).toHaveTextContent('true');
		expect(getByTestId('server-id')).toHaveTextContent('srv-1');
		expect(getByTestId('project-id')).toHaveTextContent('project-1');

		await rerender({ projectId: 'project-1', serverId: 'srv-1', refreshKey: 1 });
		await flushPromises();

		expect(refresh).toHaveBeenCalledTimes(1);
		expect(mounted).toHaveBeenCalledTimes(1);
	});

	it('mounts a fresh view when switching to another server', async () => {
		const { rerender } = renderPreview();
		await flushPromises();

		await rerender({ projectId: 'project-1', serverId: 'srv-2', refreshKey: 0 });
		await flushPromises();

		expect(mounted).toHaveBeenCalledTimes(2);
		expect(refresh).not.toHaveBeenCalled();
	});

	it('forwards deleted and name change events from the server view', async () => {
		const { getByTestId, emitted } = renderPreview();
		await flushPromises();

		await userEvent.click(getByTestId('delete-btn'));
		await userEvent.click(getByTestId('rename-btn'));

		expect(emitted('deleted')).toEqual([['srv-1']]);
		expect(emitted('nameChange')).toEqual([['Renamed server']]);
	});

	it('stages the selected element with both IDs and requests focus for the composer', async () => {
		const { findByTestId } = renderPreview();
		const store = useInstanceAiStore();
		const focusRequests = store.composerFocusRequest;

		await userEvent.click(await findByTestId('pick'));

		expect(store.pendingComposerAttachments).toEqual([
			{ type: 'element', appId: 'orders', mcpServerId: 'srv-1', tagName: 'button', text: 'Save' },
		]);
		expect(store.composerFocusRequest).toBe(focusRequests + 1);
	});

	it('shows the selected app only on its own server until the composer clears it', async () => {
		const { findByTestId } = renderPreview();
		const store = useInstanceAiStore();
		const selection = await findByTestId('selection');

		store.setComposerElementAppId('orders', 'srv-1');
		await flushPromises();
		expect(selection).toHaveTextContent('orders');
		expect(store.hasComposerElementFor('orders')).toBe(false);

		store.setComposerElementAppId('orders', 'srv-2');
		await flushPromises();
		expect(selection).toBeEmptyDOMElement();

		store.setComposerElementAppId('orders');
		await flushPromises();
		expect(selection).toBeEmptyDOMElement();

		store.setComposerElementAppId('orders', 'srv-1');
		await flushPromises();
		expect(selection).toHaveTextContent('orders');
		store.setComposerElementAppId(null);
		await flushPromises();
		expect(selection).toBeEmptyDOMElement();
	});

	it('shows no building wave while the Assistant is idle', async () => {
		const { queryByTestId } = renderPreview();
		await flushPromises();

		expect(queryByTestId('building-indicator')).not.toBeInTheDocument();
	});

	it('shows the building wave while a live turn works on this server', async () => {
		const { findByTestId, queryByTestId } = renderPreview();
		await flushPromises();

		thread.artifactTurns = [liveTurn({ action: 'add-tools', serverId: 'srv-1' })];
		expect(await findByTestId('building-indicator')).toBeInTheDocument();

		thread.artifactTurns = [liveTurn({ action: 'add-tools', serverId: 'srv-2' })];
		await flushPromises();
		expect(queryByTestId('building-indicator')).not.toBeInTheDocument();
	});

	it('shows the building wave while a message about this server streams', async () => {
		const { findByTestId } = renderPreview();
		await flushPromises();

		thread.activeArtifactId = 'srv-1';
		thread.isStreaming = true;

		expect(await findByTestId('building-indicator')).toBeInTheDocument();
	});
});
