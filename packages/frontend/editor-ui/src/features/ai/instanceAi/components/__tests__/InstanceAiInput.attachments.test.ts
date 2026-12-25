import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { fireEvent, waitFor, within } from '@testing-library/vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { computed, defineComponent, h, nextTick, ref, toValue, type MaybeRefOrGetter } from 'vue';
import { createComponentRenderer } from '@/__tests__/render';
import InstanceAiInput from '../InstanceAiInput.vue';
import AttachmentPreview from '../AttachmentPreview.vue';
import type { ContextChip } from '../../instanceAi.contextChip';
import { useInstanceAiStore } from '../../instanceAi.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { usePostHog } from '@/app/stores/posthog.store';
import type { AssistantMentionSelection } from '@/features/ai/assistant-at-mentions/assistantAtMentions.types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { INodeTypeDescription } from 'n8n-workflow';
import type { InstanceAiElementAttachment } from '@n8n/api-types';
import type { GatewayActionChip } from '@/features/ai/instanceAi/gatewayActionsOffer';

const telemetryTrack = vi.hoisted(() => vi.fn());

// jsdom lacks elementFromPoint, and ProseMirror calls it on a click in the inline-mention
// editor. Kept to this file: the editor-ui setup leaves it undefined on purpose.
let addedElementFromPoint = false;
beforeAll(() => {
	if (Object.getOwnPropertyDescriptor(Document.prototype, 'elementFromPoint')) return;
	Object.defineProperty(Document.prototype, 'elementFromPoint', {
		configurable: true,
		value: () => null,
	});
	addedElementFromPoint = true;
});
afterAll(() => {
	if (addedElementFromPoint) Reflect.deleteProperty(Document.prototype, 'elementFromPoint');
});

// What the @ menu offers. The composable has its own tests; these check the wiring.
const mentionGatewayActions = ref<GatewayActionChip[]>([]);
let mentionGatewayActionsOptions:
	| { menuOpen: MaybeRefOrGetter<boolean>; attachedSlugs: MaybeRefOrGetter<readonly string[]> }
	| undefined;
vi.mock('@/features/ai/instanceAi/composables/useMentionGatewayActions', () => ({
	useMentionGatewayActions: (options: typeof mentionGatewayActionsOptions) => {
		mentionGatewayActionsOptions = options;
		return computed(() => mentionGatewayActions.value);
	},
}));

// The plus menu asks for a router; keep the rest of vue-router real.
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ push: vi.fn() }),
}));

const showMessageMock = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showMessage: showMessageMock, showError: vi.fn() }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: vi.fn(() => ({ track: telemetryTrack })),
}));

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: vi.fn(() => ({ addEventListener: vi.fn(() => () => {}) })),
}));

const defaultProps = () => ({
	isStreaming: false,
	isSubmitting: false,
	isAwaitingConfirmation: false,
	currentThreadId: 'thread-1',
	amendContext: null,
	contextualSuggestion: null,
	isWorkflowBuilderAvailable: true,
	contextChip: null,
});

const renderComponent = createComponentRenderer(InstanceAiInput, {
	props: defaultProps(),
});

describe('InstanceAiInput — staged node attachments', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		telemetryTrack.mockClear();
	});

	it('keeps the existing input menu enabled when the host turns mentions off, with no paperclip', () => {
		const { getByTestId, queryByTestId } = renderComponent();

		expect(getByTestId('instance-ai-input-menu')).toBeEnabled();
		expect(queryByTestId('chat-input-attach-button')).not.toBeInTheDocument();
	});

	it('consumes staged attachments into the draft without touching already-typed text', async () => {
		const { getByRole } = renderComponent();
		const store = useInstanceAiStore();

		const textbox = getByRole('textbox');
		await userEvent.type(textbox, 'my question');

		store.stageNodeSets('w1', [{ nodes: [{ id: 'n1', name: 'A' }] }]);

		await waitFor(() => expect(store.pendingComposerAttachments).toHaveLength(0));

		expect(textbox).toHaveValue('my question');
	});

	it('dedups re-staging the same selection instead of stacking duplicate chips', async () => {
		const { findAllByTestId, queryAllByTestId } = renderComponent();
		const store = useInstanceAiStore();

		store.stageNodeSets('w1', [{ nodes: [{ id: 'n1', name: 'A' }] }]);
		await findAllByTestId('nodes-chip-node');

		store.stageNodeSets('w1', [{ nodes: [{ id: 'n1', name: 'A' }] }]);
		await waitFor(() => expect(store.pendingComposerAttachments).toHaveLength(0));
		expect(queryAllByTestId('nodes-chip-node')).toHaveLength(1);

		store.stageNodeSets('w1', [{ nodes: [{ id: 'n2', name: 'B' }] }]);
		await waitFor(() => expect(queryAllByTestId('nodes-chip-node')).toHaveLength(2));
	});

	it('enables send with staged chips and empty text, and restores chips on failed send', async () => {
		const { emitted, findAllByTestId, findByTestId, queryAllByTestId } = renderComponent();
		const store = useInstanceAiStore();

		store.stageNodeSets('w1', [{ nodes: [{ id: 'n1', name: 'A' }] }]);
		await findAllByTestId('nodes-chip-node');

		const sendButton = await findByTestId('instance-ai-send-button');
		expect(sendButton).toBeEnabled();
		await userEvent.click(sendButton);

		await waitFor(() => expect(emitted().submit?.[0]).toBeDefined());
		const [message, attachments, restoreDraft] = emitted().submit[0] as [
			string,
			unknown[],
			() => boolean,
		];
		expect(message).toBe('');
		expect(attachments).toEqual([expect.objectContaining({ type: 'nodes', workflowId: 'w1' })]);
		expect(queryAllByTestId('nodes-chip-node')).toHaveLength(0);

		expect(restoreDraft()).toBe(true);
		await findAllByTestId('nodes-chip-node');
	});
});

describe('InstanceAiInput — accepted file types', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it('restricts the file types and keeps the "+" menu with acceptedMimeTypes', async () => {
		const { getByTestId, queryByTestId, getByRole, container } = renderComponent({
			props: { acceptedMimeTypes: 'text/csv,.csv' },
		});

		expect(getByTestId('instance-ai-input-menu')).toBeInTheDocument();
		// The "+" menu has the attach action, so the composer shows no second attach button.
		expect(queryByTestId('chat-input-attach-button')).not.toBeInTheDocument();
		expect(container.querySelector('input[type="file"]')).toHaveAttribute(
			'accept',
			'text/csv,.csv',
		);

		const file = new File(['zip'], 'archive.zip', { type: 'application/zip' });
		const drop = new Event('drop', { bubbles: true, cancelable: true });
		Object.defineProperty(drop, 'dataTransfer', {
			value: { files: [file], types: ['Files'], items: [{ kind: 'file', type: file.type }] },
		});
		getByRole('textbox').dispatchEvent(drop);
		await nextTick();

		expect(showMessageMock).toHaveBeenCalledWith({
			type: 'error',
			title: 'archive.zip is not a supported file type',
		});
	});
});

describe('InstanceAiInput — file attachments', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	function stubObjectUrls() {
		const createObjectURL = vi.fn((_file: Blob) => 'blob:preview');
		const revokeObjectURL = vi.fn();
		vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
		return { createObjectURL, revokeObjectURL };
	}

	function stubNoReducedMotion() {
		// stubGlobal, not spyOn: restoring a spy on the setup mock leaves later tests without reduced motion.
		vi.stubGlobal(
			'matchMedia',
			vi.fn((query: string) => ({
				matches: query === '(prefers-reduced-motion: reduce)' ? false : true,
				media: query,
				onchange: null,
				addListener: vi.fn(),
				removeListener: vi.fn(),
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				dispatchEvent: vi.fn(),
			})),
		);
	}

	it('focuses attachments with Up from an empty input and returns with Escape', async () => {
		const { container, getByRole } = renderComponent();
		const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
		await userEvent.upload(fileInput, new File(['notes'], 'notes.txt', { type: 'text/plain' }));
		const textbox = getByRole('textbox');
		await userEvent.click(textbox);
		await userEvent.keyboard('{ArrowUp}');
		expect(document.activeElement).toBe(container.querySelector('.n8n-attachment'));
		await userEvent.keyboard('{Escape}');
		expect(textbox).toHaveFocus();
	});

	it.each([
		{ altKey: true },
		{ ctrlKey: true },
		{ metaKey: true },
		{ shiftKey: true },
		{ isComposing: true },
		{ keyCode: 229 },
		{ repeat: true },
	])('keeps input focus for modified or composing Up: %j', async (options) => {
		const { container, getByRole } = renderComponent();
		await userEvent.upload(
			container.querySelector<HTMLInputElement>('input[type="file"]')!,
			new File(['notes'], 'notes.txt', { type: 'text/plain' }),
		);
		const textbox = getByRole('textbox');
		await userEvent.click(textbox);
		await fireEvent.keyDown(textbox, { key: 'ArrowUp', ...options });
		expect(textbox).toHaveFocus();
	});

	it('keeps Up in the input when it has text or no attachments', async () => {
		const { container, getByRole } = renderComponent();
		const textbox = getByRole('textbox');
		await userEvent.click(textbox);
		await userEvent.keyboard('{ArrowUp}');
		expect(textbox).toHaveFocus();
		await userEvent.upload(
			container.querySelector<HTMLInputElement>('input[type="file"]')!,
			new File(['notes'], 'notes.txt', { type: 'text/plain' }),
		);
		await userEvent.click(textbox);
		await userEvent.type(textbox, 'Draft');
		await userEvent.keyboard('{ArrowUp}');
		expect(textbox).toHaveFocus();
	});

	it('creates a preview URL for image files and revokes it when a file is removed', async () => {
		stubNoReducedMotion();
		const { createObjectURL, revokeObjectURL } = stubObjectUrls();
		const { container, findByAltText, findByTestId } = renderComponent({
			props: { acceptedMimeTypes: 'image/*' },
		});
		const file = new File(['image'], 'preview.png', { type: 'image/png' });
		const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;

		await userEvent.upload(fileInput, file);

		expect(createObjectURL).toHaveBeenCalledWith(file);
		expect(await findByAltText('preview.png')).toHaveAttribute('src', 'blob:preview');

		await userEvent.click(await findByTestId('attachment-remove'));
		await waitFor(() =>
			expect(document.body.querySelector('img[role="presentation"]')).toBeInTheDocument(),
		);
		const sprite = document.body.querySelector('img[role="presentation"]')!;
		await fireEvent.error(sprite);

		await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview'));
	});

	it('blocks submission until image removal finishes', async () => {
		stubNoReducedMotion();
		stubObjectUrls();
		const { emitted, container, getByRole, getByTestId } = renderComponent({
			props: { acceptedMimeTypes: 'image/*' },
		});
		const textbox = getByRole('textbox');
		await userEvent.type(textbox, 'Send this message');

		const file = new File(['image'], 'preview.png', { type: 'image/png' });
		const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
		await userEvent.upload(fileInput, file);

		const sendButton = getByTestId('instance-ai-send-button');
		await userEvent.click(getByTestId('attachment-remove'));
		await userEvent.click(sendButton);

		await userEvent.click(textbox);
		await userEvent.keyboard('{Enter}');
		expect(emitted().submit).toBeUndefined();

		const sprite = document.body.querySelector('img[role="presentation"]')!;
		await fireEvent.error(sprite);
		await waitFor(() => expect(document.querySelector('.n8n-attachment')).not.toBeInTheDocument());
		await userEvent.click(sendButton);
		await waitFor(() => expect(emitted().submit).toHaveLength(1));
	});
});

const renderAttachmentPreview = createComponentRenderer(AttachmentPreview);

describe('AttachmentPreview — nodes attachment delegation', () => {
	it('delegates a nodes attachment to NodesAttachmentChips instead of the workflow/file branches', () => {
		const { queryByTestId, getByTestId, container } = renderAttachmentPreview({
			props: {
				attachment: {
					type: 'nodes',
					workflowId: 'w1',
					sets: [{ nodes: [{ id: 'n1', name: 'A' }] }],
				},
			},
		});

		expect(queryByTestId('attachment-preview-resource')).not.toBeInTheDocument();
		expect(container.querySelector('[class*="chatFile"]')).not.toBeInTheDocument();
		expect(getByTestId('nodes-chip-node')).toBeInTheDocument();
	});

	it('lets a removable workflow card emit resource removal', async () => {
		const { getByTestId, emitted } = renderAttachmentPreview({
			props: {
				attachment: { type: 'workflow', id: 'w1', name: 'Orders' },
				isRemovable: true,
			},
		});

		await userEvent.click(
			within(getByTestId('attachment-preview-resource')).getByTestId('attachment-remove'),
		);
		expect(emitted()['remove-resource']).toHaveLength(1);
	});
});

const workflowMentionSelection: AssistantMentionSelection = {
	item: {
		key: 'workflow:w1:w1',
		kind: 'workflow',
		source: 'workflows',
		label: 'Orders',
		breadcrumbs: ['Orders'],
		workflowId: 'w1',
		entityId: 'w1',
		workflowName: 'Orders',
	},
	attachment: { type: 'workflow', id: 'w1', name: 'Orders' },
	truncated: false,
	telemetry: { mode: 'browse', resultPosition: 1, queryLength: 0 },
};

const nodeMentionSelection: AssistantMentionSelection = {
	item: {
		key: 'node:w1:n1',
		kind: 'node',
		source: 'artifacts',
		label: 'Validate',
		breadcrumbs: ['Orders', 'Validate'],
		workflowId: 'w1',
		entityId: 'n1',
		workflowName: 'Orders',
	},
	attachment: {
		type: 'nodes',
		workflowId: 'w1',
		workflowName: 'Orders',
		sets: [{ nodes: [{ id: 'n1', name: 'Validate' }] }],
	},
	truncated: false,
	telemetry: { mode: 'search', resultPosition: 2, queryLength: 3 },
};

const stubOpenMetrics = {
	mode: 'search',
	queryLength: 3,
	resultCount: 4,
	ambiguousResultCount: 2,
	submenuOpenCount: 1,
} as const;

const MentionPickerStub = defineComponent({
	name: 'AssistantAtMentionPicker',
	props: {
		modelValue: { type: Boolean, default: false },
		query: { type: String, default: '' },
		excludedKeys: { type: Array, default: () => [] },
		gatewayActions: { type: Array<GatewayActionChip>, default: () => [] },
	},
	emits: ['select', 'update:modelValue', 'empty-search', 'select-gateway-action'],
	setup(props, { emit, expose }) {
		expose({
			getOpenMetrics: () => stubOpenMetrics,
			handleExternalKeydown: () => false,
			flushEmptySearch: () => {},
		});
		return () =>
			h(
				'div',
				{
					'data-test-id': 'mention-picker-stub',
					'data-query': props.query,
					'data-excluded-keys': props.excludedKeys.join(','),
					'data-gateway-actions': props.gatewayActions.map(({ slug }) => slug).join(','),
				},
				[
					h(
						'button',
						{
							'data-test-id': 'mention-picker-select-gateway-action',
							onClick: () =>
								emit('select-gateway-action', props.gatewayActions[0], {
									mode: 'search',
									resultPosition: 1,
									queryLength: 3,
								}),
						},
						'Select Gateway credits action',
					),
					h(
						'button',
						{
							'data-test-id': 'mention-picker-select',
							onClick: () => emit('select', workflowMentionSelection),
						},
						'Select workflow',
					),
					h(
						'button',
						{
							'data-test-id': 'mention-picker-select-node',
							onClick: () => emit('select', nodeMentionSelection),
						},
						'Select node',
					),
					h(
						'button',
						{
							'data-test-id': 'mention-picker-dismiss',
							onClick: () => emit('update:modelValue', false),
						},
						'Dismiss',
					),
					h(
						'button',
						{
							'data-test-id': 'mention-picker-empty-search',
							onClick: () => emit('empty-search', 'Slack'),
						},
						'Report empty search',
					),
					// The real menu opens itself on its trigger and reports it through v-model.
					h(
						'button',
						{
							'data-test-id': 'mention-picker-open',
							onClick: () => emit('update:modelValue', true),
						},
						'Open from button',
					),
				],
			);
	},
});

const renderMentionsInput = createComponentRenderer(InstanceAiInput, {
	props: {
		...defaultProps(),
		mentionsEnabled: true,
		mentionProjectId: 'project-1',
		mentionArtifacts: [{ id: 'w1', name: 'Orders', origin: 'built' }],
	},
	global: { stubs: { AssistantAtMentionPicker: MentionPickerStub } },
});

describe('InstanceAiInput — mention attachments', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		telemetryTrack.mockClear();
	});

	it('tracks a typed picker open without sending draft text', async () => {
		const { getByRole } = renderMentionsInput();

		await userEvent.type(getByRole('textbox'), '@');

		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_OPENED_AI_ASSISTANT_MENTION_PICKER,
			{ thread_id: 'thread-1', source: 'typed' },
		);
	});

	it('tracks a dismissed picker with the list snapshot and thread id', async () => {
		const { getByRole, getByTestId } = renderMentionsInput();
		await userEvent.type(getByRole('textbox'), '@ord');

		await userEvent.click(getByTestId('mention-picker-dismiss'));

		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_DISMISSED_AI_ASSISTANT_MENTION_PICKER,
			{
				thread_id: 'thread-1',
				source: 'typed',
				reason: 'closed_menu',
				mode: 'search',
				query_length: 3,
				result_count: 4,
				ambiguous_result_count: 2,
				submenu_open_count: 1,
			},
		);
	});

	it('tracks a button open, and attributes a later empty search to the button', async () => {
		const { getByTestId } = renderMentionsInput();

		await userEvent.click(getByTestId('mention-picker-open'));

		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_OPENED_AI_ASSISTANT_MENTION_PICKER,
			{ thread_id: 'thread-1', source: 'button' },
		);

		await userEvent.click(getByTestId('mention-picker-empty-search'));

		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_SEARCHED_AI_ASSISTANT_MENTIONS_WITHOUT_RESULTS,
			expect.objectContaining({ source: 'button' }),
		);
	});

	it('tracks an empty search with the redacted query, its node type match and the tab count', async () => {
		useNodeTypesStore().setNodeTypes([
			// A plain object: a mock proxy answers `hidden` with a truthy function.
			{ name: 'n8n-nodes-base.slack', displayName: 'Slack', version: 1 } as INodeTypeDescription,
		]);
		const { getByRole, getByTestId } = renderMentionsInput();
		await userEvent.type(getByRole('textbox'), '@sla');

		await userEvent.click(getByTestId('mention-picker-empty-search'));

		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_SEARCHED_AI_ASSISTANT_MENTIONS_WITHOUT_RESULTS,
			{
				thread_id: 'thread-1',
				source: 'typed',
				query: 'Slack',
				query_length: 5,
				matched_node_type: 'n8n-nodes-base.slack',
				artifact_count: 1,
			},
		);
	});

	it('does not track a dismissal when a mention is selected', async () => {
		const { getByRole, getByTestId } = renderMentionsInput();
		await userEvent.type(getByRole('textbox'), '@');

		await userEvent.click(getByTestId('mention-picker-select'));
		// The menu reports its own close after the selection landed.
		await userEvent.click(getByTestId('mention-picker-dismiss'));

		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_AI_ASSISTANT_MENTION,
			expect.objectContaining({ kind: 'workflow' }),
		);
		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_DISMISSED_AI_ASSISTANT_MENTION_PICKER,
			expect.anything(),
		);
	});

	it('re-parses a typed mention after project availability resolves', async () => {
		let resolveWorkflows!: (workflows: Array<{ id: string }>) => void;
		const workflows = new Promise<Array<{ id: string }>>((resolve) => {
			resolveWorkflows = resolve;
		});
		vi.spyOn(useWorkflowsListStore(), 'searchWorkflows').mockReturnValue(workflows as never);
		const { getByRole, getByTestId } = renderMentionsInput({
			props: { mentionArtifacts: [] },
		});

		await userEvent.type(getByRole('textbox'), '@ord');
		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_OPENED_AI_ASSISTANT_MENTION_PICKER,
			expect.anything(),
		);

		resolveWorkflows([{ id: 'w2' }]);

		await waitFor(() =>
			expect(getByTestId('mention-picker-stub')).toHaveAttribute('data-query', 'ord'),
		);
		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_OPENED_AI_ASSISTANT_MENTION_PICKER,
			{ thread_id: 'thread-1', source: 'typed' },
		);
	});

	it('stages the workflow as a draft attachment without inserting text', async () => {
		const { getByRole, getByTestId, emitted } = renderMentionsInput();
		const textbox = getByRole('textbox');
		await userEvent.type(textbox, 'Compare ');
		await userEvent.click(getByTestId('mention-picker-select'));

		expect(textbox).toHaveValue('Compare ');
		expect(getByTestId('attachment-preview-resource')).toHaveTextContent('Orders');
		// The pick stays a draft: the workflow reaches the thread with the submit only.
		expect(emitted().submit).toBeUndefined();
		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_AI_ASSISTANT_MENTION,
			{
				thread_id: 'thread-1',
				kind: 'workflow',
				mode: 'browse',
				source: 'workflows',
				result_position: 1,
				query_length: 0,
				already_artifact: true,
				artifact_origin: 'built',
			},
		);
	});

	it('tracks a duplicate pick as a selection without staging it twice', async () => {
		const { getByTestId, getAllByTestId } = renderMentionsInput();

		await userEvent.click(getByTestId('mention-picker-select'));
		await userEvent.click(getByTestId('mention-picker-select'));

		expect(getAllByTestId('attachment-preview-resource')).toHaveLength(1);
		expect(
			telemetryTrack.mock.calls.filter(
				([event]) => event === TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_AI_ASSISTANT_MENTION,
			),
		).toHaveLength(2);
	});

	it('submits the mention bookkeeping, and keeps a restored mention a duplicate', async () => {
		const { getByTestId, getAllByTestId, findByTestId, emitted } = renderMentionsInput();
		await userEvent.click(getByTestId('mention-picker-select'));
		await userEvent.click(await findByTestId('instance-ai-send-button'));

		const firstSubmit = emitted().submit?.[0] as [
			string,
			unknown[],
			() => boolean,
			unknown,
			number,
			unknown,
			string[],
		];
		expect(firstSubmit[1]).toEqual([{ type: 'workflow', id: 'w1', name: 'Orders' }]);
		expect(firstSubmit[5]).toEqual({
			total: 1,
			workflow: 1,
			node: 0,
			group: 0,
			agent: 0,
			gateway_action: 0,
		});
		expect(firstSubmit[6]).toEqual(['w1']);

		// A refused send gives the draft back; picking the same workflow again stages nothing new.
		expect(firstSubmit[2]()).toBe(true);
		await findByTestId('attachment-preview-resource');
		await userEvent.click(getByTestId('mention-picker-select'));
		expect(getAllByTestId('attachment-preview-resource')).toHaveLength(1);
		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_REMOVED_AI_ASSISTANT_MENTION,
			expect.anything(),
		);

		// Once sent, the same workflow can be mentioned again in the next message.
		await userEvent.click(await findByTestId('instance-ai-send-button'));
		await userEvent.click(getByTestId('mention-picker-select'));
		expect(getAllByTestId('attachment-preview-resource')).toHaveLength(1);
		expect(emitted().submit).toHaveLength(2);
	});

	it('adds node context with parent workflow metadata', async () => {
		const { getByTestId, getByRole, emitted } = renderMentionsInput({
			props: { mentionArtifacts: [{ id: 'artifact', name: 'Other workflow' }] },
		});
		await userEvent.click(getByTestId('mention-picker-select-node'));

		expect(getByRole('textbox')).toHaveValue('');
		await userEvent.click(getByTestId('instance-ai-send-button'));
		const submit = emitted().submit?.[0] as [string, unknown[]];
		expect(submit[1]).toEqual([
			{
				type: 'nodes',
				workflowId: 'w1',
				workflowName: 'Orders',
				sets: [{ nodes: [{ id: 'n1', name: 'Validate' }] }],
			},
		]);
		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_AI_ASSISTANT_MENTION,
			{
				thread_id: 'thread-1',
				kind: 'node',
				mode: 'search',
				source: 'artifacts',
				result_position: 2,
				query_length: 3,
				already_artifact: false,
				artifact_origin: null,
			},
		);
	});

	it('tracks the removal of a mention with its workflow card', async () => {
		const { getByTestId, queryByTestId } = renderMentionsInput();
		await userEvent.click(getByTestId('mention-picker-select'));
		await userEvent.click(
			within(getByTestId('attachment-preview-resource')).getByTestId('attachment-remove'),
		);

		expect(queryByTestId('attachment-preview-resource')).not.toBeInTheDocument();
		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_REMOVED_AI_ASSISTANT_MENTION,
			{ thread_id: 'thread-1', kind: 'workflow' },
		);
	});

	it.each<ContextChip>([
		{ type: 'agent-artifact', label: 'Support agent', agentId: 'agent-1', projectId: 'project-1' },
		{
			type: 'agent-preview-session',
			label: 'Support agent',
			agentId: 'agent-1',
			threadId: 'preview-thread',
		},
	])('hides the agent of a $type hand-off chip from the picker', (contextChip) => {
		const { getByTestId } = renderMentionsInput({
			props: { contextChip },
		});

		expect(getByTestId('mention-picker-stub')).toHaveAttribute(
			'data-excluded-keys',
			'agent:agent-1',
		);
	});
});

describe('InstanceAiInput — staged element attachment', () => {
	const element = (
		overrides: Partial<InstanceAiElementAttachment> = {},
	): InstanceAiElementAttachment => ({
		type: 'element',
		appId: 'app-1',
		tagName: 'button',
		text: 'Save',
		...overrides,
	});

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it('shows the picked element as a removable card and tells the store which app it is for', async () => {
		const { findByTestId, queryByTestId } = renderComponent();
		const store = useInstanceAiStore();

		store.stageElement(element());

		expect(await findByTestId('attachment-preview-element')).toHaveTextContent('button: "Save"');
		expect(store.hasComposerElementFor('app-1')).toBe(true);

		await userEvent.click(
			within(await findByTestId('attachment-preview-element')).getByTestId('attachment-remove'),
		);

		await waitFor(() =>
			expect(queryByTestId('attachment-preview-element')).not.toBeInTheDocument(),
		);
		expect(store.hasComposerElementFor('app-1')).toBe(false);
	});

	it('shortens long element text in the chip', async () => {
		const { findByTestId } = renderComponent();
		const store = useInstanceAiStore();

		store.stageElement(element({ tagName: 'span', text: 'Programme is taking shape for the day' }));

		expect(await findByTestId('attachment-preview-element')).toHaveTextContent(
			'span: "Programme is taking shap..."',
		);
	});

	it('replaces the earlier element when another one is picked', async () => {
		const { findByTestId, queryAllByTestId } = renderComponent();
		const store = useInstanceAiStore();
		store.stageElement(element());
		await findByTestId('attachment-preview-element');

		store.stageElement(element({ tagName: 'h1', text: 'Title' }));

		await waitFor(() =>
			expect(queryAllByTestId('attachment-preview-element')[0]).toHaveTextContent('h1: "Title"'),
		);
		expect(queryAllByTestId('attachment-preview-element')).toHaveLength(1);
	});

	it('sends the element with the message', async () => {
		const { emitted, findByTestId, getByRole } = renderComponent();
		const store = useInstanceAiStore();
		store.stageElement(element());
		await findByTestId('attachment-preview-element');
		await userEvent.type(getByRole('textbox'), 'remove this');

		await userEvent.click(await findByTestId('instance-ai-send-button'));

		await waitFor(() => expect(emitted().submit?.[0]).toBeDefined());
		const [message, attachments] = emitted().submit[0] as [string, unknown[]];
		expect(message).toBe('remove this');
		expect(attachments).toEqual([expect.objectContaining({ type: 'element', appId: 'app-1' })]);
	});
});

describe('InstanceAiInput — inline mentions', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		vi.spyOn(usePostHog(), 'isFeatureEnabled').mockReturnValue(true);
		// jsdom has no layout, and the rich editor measures the caret to scroll it into view.
		const rect = new DOMRect();
		const rects = Object.assign([rect], { item: () => rect }) as unknown as DOMRectList;
		Range.prototype.getClientRects ??= () => rects;
		Range.prototype.getBoundingClientRect ??= () => rect;
		vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue(rects);
		vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(rect);
		vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue(rects);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('keeps pasted images at the caret and renumbers them when a card is removed', async ({
		onTestFinished,
	}) => {
		vi.stubGlobal('URL', {
			...URL,
			createObjectURL: (file: File) => `blob:${file.name}`,
			revokeObjectURL: vi.fn(),
		});
		onTestFinished(() => {
			vi.unstubAllGlobals();
		});
		const { container, emitted, getByTestId, getAllByTestId, findByText } = renderMentionsInput({
			props: { inlineMentions: true, acceptedMimeTypes: 'image/*' },
		});
		await waitFor(() => expect(container.querySelector('[contenteditable]')).not.toBeNull());
		await userEvent.click(getByTestId('mention-picker-select'));
		const editor = container.querySelector<HTMLElement>('[contenteditable]')!;
		for (const name of ['first.png', 'second.png']) {
			const file = new File(['image'], name, { type: 'image/png' });
			await fireEvent.paste(editor, { clipboardData: { files: [file], getData: () => '' } });
		}
		expect((await findByText('Image 2')).parentElement?.querySelector('img')).toHaveAttribute(
			'src',
			'blob:second.png',
		);
		await userEvent.click(getAllByTestId('attachment-remove')[0]);
		await waitFor(() => expect(editor.textContent).toBe('Orders Image 1 '));
		expect(editor.querySelector('img')).toHaveAttribute('src', 'blob:second.png');
		await userEvent.click(getByTestId('instance-ai-send-button'));
		await waitFor(() => expect(emitted().submit).toHaveLength(1));
		const [message, attachments] = emitted().submit[0] as [string, unknown[]];
		expect(message).toBe('[@Orders](n8n-resource://workflow/w1) [Image 1]');
		expect(attachments).toEqual([
			expect.objectContaining({ type: 'file', fileName: 'second.png' }),
			{ type: 'workflow', id: 'w1', name: 'Orders' },
		]);
	});

	it('restores a refused message without linking it to a new image', async () => {
		const { container, emitted, getByTestId, findByText } = renderMentionsInput({
			props: { inlineMentions: true, acceptedMimeTypes: 'image/*' },
		});
		await userEvent.click(getByTestId('mention-picker-select'));
		const editor = container.querySelector<HTMLElement>('[contenteditable]')!;
		const pasteImage = async (name: string) => {
			const file = new File(['image'], name, { type: 'image/png' });
			await fireEvent.paste(editor, { clipboardData: { files: [file], getData: () => '' } });
		};
		await pasteImage('first.png');
		await findByText('Image 1');
		await userEvent.click(getByTestId('instance-ai-send-button'));
		await waitFor(() => expect(emitted().submit).toHaveLength(1));
		const [, , restoreDraft] = emitted().submit[0] as [string, unknown[], () => boolean];

		await pasteImage('second.png');
		expect(restoreDraft()).toBe(true);
		await waitFor(() => expect(editor.textContent?.trim()).toBe('Orders'));
		await userEvent.click(getByTestId('instance-ai-send-button'));
		await waitFor(() => expect(emitted().submit).toHaveLength(2));
		const [message, attachments] = emitted().submit[1] as [string, unknown[]];
		expect(message).toBe('[@Orders](n8n-resource://workflow/w1)');
		expect(attachments).toContainEqual(expect.objectContaining({ fileName: 'second.png' }));
	});

	it('keeps a picked mention in the text and sends what it points to', async () => {
		const { container, emitted, findByTestId, getByTestId, queryByTestId } = renderMentionsInput({
			props: { inlineMentions: true },
		});
		await waitFor(() => expect(container.querySelector('[contenteditable]')).not.toBeNull());

		await userEvent.click(getByTestId('mention-picker-select'));

		expect(await findByTestId('chat-token')).toHaveTextContent('Orders');
		expect(queryByTestId('attachment-preview-resource')).not.toBeInTheDocument();

		await userEvent.click(await findByTestId('instance-ai-send-button'));

		await waitFor(() => expect(emitted().submit?.[0]).toBeDefined());
		const [message, attachments, restoreDraft, , , mentionCounts, workflowIds] = emitted()
			.submit[0] as [string, unknown[], () => boolean, unknown, unknown, unknown, string[]];
		expect(message).toBe('[@Orders](n8n-resource://workflow/w1)');
		expect(attachments).toEqual([{ type: 'workflow', id: 'w1', name: 'Orders' }]);
		expect(mentionCounts).toEqual(expect.objectContaining({ workflow: 1, total: 1 }));
		expect(workflowIds).toEqual(['w1']);

		// A refused send puts the token back in the text, not as a staged chip.
		expect(restoreDraft()).toBe(true);
		expect(await findByTestId('chat-token')).toHaveTextContent('Orders');
		expect(queryByTestId('attachment-preview-resource')).not.toBeInTheDocument();
	});

	it('puts a typed mention where the @ was, between the text around it', async () => {
		const { container, emitted, findByTestId, getByTestId } = renderMentionsInput({
			props: { inlineMentions: true },
		});
		await waitFor(() => expect(container.querySelector('[contenteditable]')).not.toBeNull());
		const editor = container.querySelector<HTMLElement>('[contenteditable]');
		if (!editor) throw new Error('No editor');

		await userEvent.type(editor, 'Fix @Ord');
		await waitFor(() =>
			expect(getByTestId('mention-picker-stub')).toHaveAttribute('data-query', 'Ord'),
		);
		await userEvent.click(getByTestId('mention-picker-select'));
		expect(await findByTestId('chat-token')).toHaveTextContent('Orders');
		await userEvent.type(editor, 'today');

		await userEvent.click(await findByTestId('instance-ai-send-button'));

		await waitFor(() => expect(emitted().submit?.[0]).toBeDefined());
		const [message] = emitted().submit[0] as [string];
		expect(message).toBe('Fix [@Orders](n8n-resource://workflow/w1) today');
	});

	it('keeps Enter for a focused button while the picker is open', async () => {
		const { container, getByTestId } = renderMentionsInput({ props: { inlineMentions: true } });
		await waitFor(() => expect(container.querySelector('[contenteditable]')).not.toBeNull());
		const editor = container.querySelector<HTMLElement>('[contenteditable]');
		if (!editor) throw new Error('No editor');

		await userEvent.type(editor, '@Ord');
		await waitFor(() =>
			expect(getByTestId('mention-picker-stub')).toHaveAttribute('data-query', 'Ord'),
		);

		const pressEnter = (target: HTMLElement) => {
			const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
			target.dispatchEvent(event);
			return event.defaultPrevented;
		};
		expect(pressEnter(getByTestId('mention-picker-open'))).toBe(false);
		// Enter in the editor picks from the open list, so it does not send.
		expect(pressEnter(editor)).toBe(true);
	});

	it('turns the mentions into plain text when the project changes', async () => {
		const { container, emitted, findByTestId, getByTestId, queryByTestId, rerender } =
			renderMentionsInput({ props: { inlineMentions: true } });
		await waitFor(() => expect(container.querySelector('[contenteditable]')).not.toBeNull());
		await userEvent.click(getByTestId('mention-picker-select'));
		expect(await findByTestId('chat-token')).toBeInTheDocument();

		await rerender({ mentionProjectId: 'project-2' });

		await waitFor(() => expect(queryByTestId('chat-token')).not.toBeInTheDocument());
		await userEvent.click(await findByTestId('instance-ai-send-button'));
		await waitFor(() => expect(emitted().submit?.[0]).toBeDefined());
		const [message, attachments] = emitted().submit[0] as [string, unknown[] | undefined];
		expect(message).toBe('@Orders');
		expect(attachments).toBeUndefined();
	});
});

describe('Gateway credits action attachments', () => {
	const searchTheWeb = {
		type: 'gateway-action' as const,
		slug: 'n8n-connect-search-the-web',
		nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
		title: 'Search the web',
	};

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
	});

	it('loads the node types for the action icon', () => {
		renderAttachmentPreview({ props: { attachment: searchTheWeb } });

		expect(useNodeTypesStore().loadNodeTypesIfNotLoaded).toHaveBeenCalled();
	});

	it('shows an action with its title, as in the sent message', () => {
		const { getByTestId } = renderAttachmentPreview({ props: { attachment: searchTheWeb } });

		expect(getByTestId('attachment-preview-gateway-action')).toHaveTextContent('Search the web');
		expect(
			within(getByTestId('attachment-preview-gateway-action')).queryByTestId('nodes-chip-remove'),
		).not.toBeInTheDocument();
	});

	it('lets a removable action chip emit resource removal', async () => {
		const { getByTestId, emitted } = renderAttachmentPreview({
			props: { attachment: searchTheWeb, isRemovable: true },
		});

		await userEvent.click(
			within(getByTestId('attachment-preview-gateway-action')).getByTestId('nodes-chip-remove'),
		);

		expect(emitted()['remove-resource']).toHaveLength(1);
	});
});

describe('InstanceAiInput — Gateway credits actions in the mention menu', () => {
	const searchTheWeb: GatewayActionChip = {
		slug: 'n8n-connect-search-the-web',
		nodeTypeName: '@n8n/mcp-registry.n8nConnectSearchTheWeb',
		title: 'Search the web',
		tags: ['news'],
	};

	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		mentionGatewayActions.value = [searchTheWeb];
		telemetryTrack.mockClear();
	});

	afterEach(() => {
		mentionGatewayActions.value = [];
	});

	async function typeInlineMention() {
		const view = renderMentionsInput({ props: { inlineMentions: true } });
		await waitFor(() => expect(view.container.querySelector('[contenteditable]')).not.toBeNull());
		const editor = view.container.querySelector<HTMLElement>('[contenteditable]');
		if (!editor) throw new Error('No editor');
		await userEvent.type(editor, 'Build me an agent that uses @web');
		await waitFor(() =>
			expect(view.getByTestId('mention-picker-stub')).toHaveAttribute('data-query', 'web'),
		);
		await userEvent.click(view.getByTestId('mention-picker-select-gateway-action'));
		expect(await view.findByTestId('chat-token')).toHaveTextContent('Search the web');
		return view;
	}

	const inlineMessage =
		'Build me an agent that uses [@Search the web](n8n-resource://gateway-action/n8n-connect-search-the-web)';

	it('keeps a picked action in the text and sends it once', async () => {
		const { emitted, findByTestId, queryByTestId } = await typeInlineMention();
		expect(queryByTestId('attachment-preview-gateway-action')).toBeNull();
		expect(toValue(mentionGatewayActionsOptions?.attachedSlugs)).toEqual([searchTheWeb.slug]);

		await userEvent.click(await findByTestId('instance-ai-send-button'));

		await waitFor(() => expect(emitted().submit?.[0]).toBeDefined());
		const [message, attachments, , , , counts] = emitted().submit[0] as unknown[];
		expect(message).toBe(inlineMessage);
		expect(attachments).toEqual([
			expect.objectContaining({ type: 'gateway-action', slug: searchTheWeb.slug }),
		]);
		expect(counts).toEqual(expect.objectContaining({ total: 1, gateway_action: 1 }));
	});

	// An action belongs to no project, unlike the workflows and Agents.
	it('keeps a picked action when the project changes', async () => {
		const { emitted, findByTestId, rerender } = await typeInlineMention();

		await rerender({ mentionProjectId: 'project-2' });
		await userEvent.click(await findByTestId('instance-ai-send-button'));

		await waitFor(() => expect(emitted().submit?.[0]).toBeDefined());
		const [message, attachments] = emitted().submit[0] as [string, unknown[]];
		expect(message).toBe(inlineMessage);
		expect(attachments).toHaveLength(1);
	});

	it('reports a pick and its removal, and counts the action in the sent message', async () => {
		const { getByRole, getByTestId, findByTestId, emitted } = renderMentionsInput();
		const pick = async () => {
			await userEvent.type(getByRole('textbox'), '@sea');
			await userEvent.click(getByTestId('mention-picker-select-gateway-action'));
			return await findByTestId('attachment-preview-gateway-action');
		};

		const chip = await pick();
		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_AI_ASSISTANT_MENTION,
			expect.objectContaining({ kind: 'gateway_action', source: 'gateway_actions' }),
		);
		await userEvent.click(within(chip).getByTestId('nodes-chip-remove'));
		expect(telemetryTrack).toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_REMOVED_AI_ASSISTANT_MENTION,
			expect.objectContaining({ kind: 'gateway_action' }),
		);

		await pick();
		await userEvent.click(getByTestId('instance-ai-send-button'));
		await waitFor(() => expect(emitted().submit?.[0]).toBeDefined());
		expect((emitted().submit[0] as unknown[])[5]).toEqual(
			expect.objectContaining({ total: 1, gateway_action: 1 }),
		);
	});

	it('gives the mention menu the actions to offer', () => {
		const { getByTestId } = renderMentionsInput();

		expect(getByTestId('mention-picker-stub')).toHaveAttribute(
			'data-gateway-actions',
			searchTheWeb.slug,
		);
	});

	// The same chip as an offer chip makes, so the message carries the same attachment.
	it('adds a picked action as its chip and removes the typed query', async () => {
		const { getByRole, getByTestId, findByTestId } = renderMentionsInput();
		await userEvent.type(getByRole('textbox'), '@sea');

		await userEvent.click(getByTestId('mention-picker-select-gateway-action'));

		expect(await findByTestId('attachment-preview-gateway-action')).toHaveTextContent(
			'Search the web',
		);
		expect(getByRole('textbox')).toHaveValue('');
		await waitFor(() =>
			expect(toValue(mentionGatewayActionsOptions?.attachedSlugs)).toEqual([searchTheWeb.slug]),
		);
	});

	it('keeps one chip when the user picks an action that the draft already has', async () => {
		const { getByRole, getByTestId, findByTestId, getAllByTestId } = renderMentionsInput();
		const store = useInstanceAiStore();
		await userEvent.type(getByRole('textbox'), '@sea');
		await userEvent.click(getByTestId('mention-picker-select-gateway-action'));
		await findByTestId('attachment-preview-gateway-action');

		await userEvent.type(getByRole('textbox'), '@sea');
		await userEvent.click(getByTestId('mention-picker-select-gateway-action'));

		await waitFor(() => expect(getByRole('textbox')).toHaveValue(''));
		expect(getAllByTestId('attachment-preview-gateway-action')).toHaveLength(1);
		expect(store.menuGatewayActionSlugs).toEqual([searchTheWeb.slug]);
	});

	it('adds an action again after its pill is removed, and keeps its slug once', async () => {
		const { getByRole, getByTestId, findByTestId } = renderMentionsInput();
		const store = useInstanceAiStore();
		await userEvent.type(getByRole('textbox'), '@sea');
		await userEvent.click(getByTestId('mention-picker-select-gateway-action'));
		const chip = await findByTestId('attachment-preview-gateway-action');
		await userEvent.click(within(chip).getByTestId('nodes-chip-remove'));

		await userEvent.type(getByRole('textbox'), '@sea');
		await userEvent.click(getByTestId('mention-picker-select-gateway-action'));

		expect(await findByTestId('attachment-preview-gateway-action')).toBeInTheDocument();
		expect(store.menuGatewayActionSlugs).toEqual([searchTheWeb.slug]);
	});

	it('stages no mention when the draft is at the attachment limit', async () => {
		const { getByRole, getByTestId } = renderMentionsInput({
			props: { reservedAttachmentCount: 10 },
		});
		const store = useInstanceAiStore();
		await userEvent.type(getByRole('textbox'), '@');

		await userEvent.click(getByTestId('mention-picker-select'));

		expect(store.pendingComposerAttachments).toEqual([]);
		expect(telemetryTrack).not.toHaveBeenCalledWith(
			TELEMETRY_EVENT.INSTANCE_AI.USER_SELECTED_AI_ASSISTANT_MENTION,
			expect.anything(),
		);
	});

	// A refused pick adds nothing, so the offer and the typed query stay as they were.
	it('keeps the action in the offer and the typed query when the draft is at the attachment limit', async () => {
		const { getByRole, getByTestId, queryByTestId } = renderMentionsInput({
			props: { reservedAttachmentCount: 10 },
		});
		const store = useInstanceAiStore();
		await userEvent.type(getByRole('textbox'), '@sea');

		await userEvent.click(getByTestId('mention-picker-select-gateway-action'));

		expect(queryByTestId('attachment-preview-gateway-action')).toBeNull();
		expect(store.pendingComposerAttachments).toEqual([]);
		expect(store.menuGatewayActionSlugs).toEqual([]);
		expect(getByRole('textbox')).toHaveValue('@sea');
	});

	it('keeps a picked action out of the offer again when a refused send restores the draft', async () => {
		const { getByRole, getByTestId, findByTestId, emitted } = renderMentionsInput();
		const store = useInstanceAiStore();
		await userEvent.type(getByRole('textbox'), '@sea');
		await userEvent.click(getByTestId('mention-picker-select-gateway-action'));
		await findByTestId('attachment-preview-gateway-action');

		await userEvent.click(getByTestId('instance-ai-send-button'));
		await waitFor(() => expect(emitted().submit?.[0]).toBeDefined());
		expect(store.menuGatewayActionSlugs).toEqual([]);

		const restoreDraft = (emitted().submit[0] as unknown[])[2] as () => boolean;
		expect(restoreDraft()).toBe(true);
		expect(store.menuGatewayActionSlugs).toEqual([searchTheWeb.slug]);
	});

	// Not taken from the offer row, so removing its pill must not put it there.
	it('keeps a picked action out of the offer until the draft is sent, even after its pill is removed', async () => {
		const { getByRole, getByTestId, findByTestId } = renderMentionsInput();
		const store = useInstanceAiStore();
		await userEvent.type(getByRole('textbox'), '@sea');
		await userEvent.click(getByTestId('mention-picker-select-gateway-action'));
		const chip = await findByTestId('attachment-preview-gateway-action');

		await userEvent.click(within(chip).getByTestId('nodes-chip-remove'));
		expect(store.menuGatewayActionSlugs).toEqual([searchTheWeb.slug]);

		await userEvent.type(getByRole('textbox'), 'hello');
		await userEvent.click(getByTestId('instance-ai-send-button'));
		await waitFor(() => expect(store.menuGatewayActionSlugs).toEqual([]));
	});
});
