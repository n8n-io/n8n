import { describe, test, expect, vi, beforeEach } from 'vitest';
import { toArtifactTurns } from '../agentTreeArtifactTurns';
import { computed, ref, reactive, nextTick, type Ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { createTestingPinia } from '@pinia/testing';
import { useRecentWorkflowsStore } from '@/app/stores/recentWorkflows.store';
import { useSeenAppPreviewVersions } from '@n8n/frontend-module-apps';
import { useUsersStore } from '@n8n/stores/users.store';
import { DEBOUNCE_TIME } from '@/app/constants';
import {
	AGENT_BUILDER_TOOL_NAMES,
	type InstanceAiMessage,
	type InstanceAiAgentNode,
	type InstanceAiToolCallState,
} from '@n8n/api-types';
import { isArtifactTab, useCanvasPreview } from '../useCanvasPreview';
import type { ResourceEntry } from '../useResourceRegistry';
import type { ThreadTabsStorage } from '../composables/useOpenArtifactTabs';
import { useCloudBrowserTasks } from '../composables/useCloudBrowserTasks';
import type { WorkflowDraft, WorkflowDraftsByFilePath } from '../instanceAi.workflowDrafts';
import type { BuildTarget } from '../composables/useWorkflowStaging';

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

function makeToolCall(overrides: Partial<InstanceAiToolCallState>): InstanceAiToolCallState {
	return {
		toolCallId: 'tc-1',
		toolName: 'some-tool',
		args: {},
		isLoading: false,
		...overrides,
	};
}

function makeAgentNode(overrides: Partial<InstanceAiAgentNode> = {}): InstanceAiAgentNode {
	return {
		agentId: 'agent-1',
		role: 'orchestrator',
		status: 'completed',
		textContent: '',
		reasoning: '',
		toolCalls: [],
		children: [],
		timeline: [],
		...overrides,
	};
}

function makeMessage(overrides: Partial<InstanceAiMessage> = {}): InstanceAiMessage {
	return {
		id: 'msg-1',
		role: 'assistant',
		content: '',
		createdAt: new Date().toISOString(),
		...overrides,
	} as InstanceAiMessage;
}

// ---------------------------------------------------------------------------
// Thread mock
// ---------------------------------------------------------------------------

function createMockThread() {
	const messages = ref<InstanceAiMessage[]>([]) as Ref<InstanceAiMessage[]>;
	const isStreaming = ref(false);
	const isHydratingThread = ref(false);
	const producedArtifacts = ref(new Map<string, ResourceEntry>());
	const resourceNameIndex = ref(new Map<string, ResourceEntry>());
	const pendingWorkflowAttachment = ref<{ type: 'workflow'; id: string; name?: string } | null>(
		null,
	);

	return reactive({
		id: 'thread-1',
		messages,
		artifactTurns: computed(() => toArtifactTurns(messages.value)),
		isStreaming,
		isHydratingThread,
		producedArtifacts,
		resourceNameIndex,
		pendingWorkflowAttachment,
	});
}

type MockThread = ReturnType<typeof createMockThread>;

// ---------------------------------------------------------------------------
// Registry helpers — populate the thread's producedArtifacts so computed
// activeWorkflowId / activeDataTableId can derive values from tabs.
// ---------------------------------------------------------------------------

function registerWorkflow(
	thread: MockThread,
	id: string,
	name = `Workflow ${id}`,
	projectId?: string,
) {
	const entry: ResourceEntry = { type: 'workflow', id, name, projectId };
	const nextProduced = new Map(thread.producedArtifacts);
	nextProduced.set(id, entry);
	thread.producedArtifacts = nextProduced;
	const nextByName = new Map(thread.resourceNameIndex);
	nextByName.set(name.toLowerCase(), entry);
	thread.resourceNameIndex = nextByName;
}

function registerDataTable(
	thread: MockThread,
	id: string,
	name = `Table ${id}`,
	projectId?: string,
) {
	const entry: ResourceEntry = { type: 'data-table', id, name, projectId };
	const nextProduced = new Map(thread.producedArtifacts);
	nextProduced.set(id, entry);
	thread.producedArtifacts = nextProduced;
	const nextByName = new Map(thread.resourceNameIndex);
	nextByName.set(name.toLowerCase(), entry);
	thread.resourceNameIndex = nextByName;
}

function registerAgent(thread: MockThread, id: string, name = `Agent ${id}`, projectId?: string) {
	const entry: ResourceEntry = { type: 'agent', id, name, projectId };
	const nextProduced = new Map(thread.producedArtifacts);
	nextProduced.set(id, entry);
	thread.producedArtifacts = nextProduced;
	const nextByName = new Map(thread.resourceNameIndex);
	nextByName.set(name.toLowerCase(), entry);
	thread.resourceNameIndex = nextByName;
}

function registerSkill(thread: MockThread, id: string, name = `Skill ${id}`) {
	const entry: ResourceEntry = { type: 'skill', id, name };
	const nextProduced = new Map(thread.producedArtifacts);
	nextProduced.set(id, entry);
	thread.producedArtifacts = nextProduced;
}

// ---------------------------------------------------------------------------
// Route mock
// ---------------------------------------------------------------------------

function createMockRoute(threadId = 'thread-1') {
	return reactive({
		params: { threadId },
		path: '/instance-ai',
		name: 'instance-ai',
		matched: [],
		fullPath: '/instance-ai',
		query: {},
		hash: '',
		redirectedFrom: undefined,
		meta: {},
	});
}

// ---------------------------------------------------------------------------
// Test helper — create composable + flush
// ---------------------------------------------------------------------------

function setup(options?: {
	threadOverrides?: Partial<MockThread>;
	initialAgentId?: () => string | undefined;
	initialAppId?: () => string | undefined;
	initialMcpServerId?: () => string | undefined;
	tabsStorage?: ThreadTabsStorage;
	staging?: WorkflowDraft;
	isAwaitingUser?: () => boolean;
}) {
	const thread = createMockThread();
	const drafts = ref<WorkflowDraftsByFilePath>({});
	const staging = ref<WorkflowDraft | undefined>(options?.staging);
	const buildTarget = ref<BuildTarget>();
	const dismissWorkflowDrafts = vi.fn();
	if (options?.threadOverrides) Object.assign(thread, options.threadOverrides);
	const route = createMockRoute();
	// The thread view reads the browser tasks from the thread runtime in the same way.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	const cloudBrowserTasks = useCloudBrowserTasks(thread as any);

	const result = useCanvasPreview({
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		thread: thread as any,
		threadId: () => route.params.threadId,
		initialAgentId: options?.initialAgentId,
		initialAppId: options?.initialAppId,
		initialMcpServerId: options?.initialMcpServerId,
		tabsStorage: options?.tabsStorage,
		cloudBrowserTasks: () => cloudBrowserTasks.value,
		workflowDrafts: () => drafts.value,
		stagingDraft: () => staging.value,
		buildTarget: () => buildTarget.value,
		dismissWorkflowDrafts,
		isAwaitingUser: options?.isAwaitingUser,
	});

	return { ...result, thread, route, drafts, staging, buildTarget, dismissWorkflowDrafts };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

function makeDraft(filePath: string, overrides: Partial<WorkflowDraft> = {}): WorkflowDraft {
	return {
		filePath,
		revision: 1,
		workflow: { name: `Draft ${filePath}`, nodes: [], connections: {} },
		...overrides,
	};
}

describe('useCanvasPreview', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		createTestingPinia();
	});

	describe('staging a new workflow', () => {
		const fileA = 'src/workflows/a.workflow.ts';
		const stagingDraft = (revision = 0) =>
			makeDraft('staging:run-1', {
				revision,
				runId: 'run-1',
				workflow: { name: 'New workflow', nodes: [], connections: {} },
			});

		test('opens a building tab for the staging canvas and shows it', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;

			ctx.staging.value = stagingDraft();
			await nextTick();

			const tab = ctx.openTabs.value.find((t) => t.id === ctx.activeTabId.value);
			expect(tab).toMatchObject({ name: 'New workflow', building: true, draft: true });
			expect(ctx.activeWorkflowDraft.value?.filePath).toBe('staging:run-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('shows a staging canvas that is there when the view opens', async () => {
			const ctx = setup({ staging: stagingDraft() });
			await nextTick();

			expect(ctx.activeWorkflowDraft.value?.filePath).toBe('staging:run-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('keeps the tab the user picked during the run', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.selectTab('wf-1');

			ctx.staging.value = stagingDraft();
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
		});

		test('moves to the draft tab of the run when its first draft arrives', async () => {
			const ctx = setup();
			ctx.staging.value = stagingDraft(2);
			await nextTick();

			ctx.staging.value = undefined;
			ctx.drafts.value = { [fileA]: makeDraft(fileA, { runId: 'run-1' }) };
			await nextTick();

			expect(ctx.activeWorkflowDraft.value?.filePath).toBe(fileA);
			expect(ctx.openTabs.value.filter(isArtifactTab).filter((t) => t.draft)).toHaveLength(1);
		});

		test('moves the user pick of the staging tab to the draft tab', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.staging.value = stagingDraft();
			await nextTick();
			ctx.selectTab('draft:staging:run-1');
			const otherDraft = 'src/workflows/other.workflow.ts';

			ctx.staging.value = undefined;
			ctx.drafts.value = {
				[otherDraft]: makeDraft(otherDraft, { revision: 5 }),
				[fileA]: makeDraft(fileA, { runId: 'run-1' }),
			};
			await nextTick();

			expect(ctx.activeWorkflowDraft.value?.filePath).toBe(fileA);
		});

		test('closes the staging tab and the preview when staging ends with no draft', async () => {
			const ctx = setup();
			ctx.staging.value = stagingDraft();
			await nextTick();

			ctx.staging.value = undefined;
			await nextTick();

			expect(ctx.openTabs.value).toEqual([]);
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('goes back to another open tab when staging ends with no draft', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.staging.value = stagingDraft();
			await nextTick();

			ctx.staging.value = undefined;
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});
	});

	describe('building on a saved workflow', () => {
		test.each<BuildTarget['source']>(['run', 'request'])(
			'opens the tab of the workflow that the build works on (%s)',
			async (source) => {
				const ctx = setup();
				registerWorkflow(ctx.thread, 'wf-1');

				ctx.buildTarget.value = { workflowId: 'wf-1', source };
				await nextTick();

				expect(ctx.activeTabId.value).toBe('wf-1');
				expect(ctx.isPreviewVisible.value).toBe(true);
			},
		);

		test('opens the tab once it arrives', async () => {
			const ctx = setup();
			ctx.buildTarget.value = { workflowId: 'wf-1', source: 'run' };
			await nextTick();

			registerWorkflow(ctx.thread, 'wf-1');
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('does not open the workflow of an earlier turn', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');

			ctx.buildTarget.value = { workflowId: 'wf-1', source: 'thread' };
			await nextTick();

			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('moves from the staging tab to the workflow that the run reads', async () => {
			const ctx = setup();
			ctx.staging.value = makeDraft('staging:run-1', { revision: 0, runId: 'run-1' });
			await nextTick();

			ctx.staging.value = undefined;
			ctx.buildTarget.value = { workflowId: 'wf-1', source: 'run' };
			await nextTick();
			expect(ctx.isPreviewVisible.value).toBe(true);

			registerWorkflow(ctx.thread, 'wf-1');
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.openTabs.value.filter(isArtifactTab).some((tab) => tab.draft)).toBe(false);
		});
		test('closes the staging tab when the run ends before the tab of its workflow arrives', async () => {
			const ctx = setup();
			ctx.staging.value = makeDraft('staging:run-1', { revision: 0, runId: 'run-1' });
			await nextTick();
			ctx.staging.value = undefined;
			ctx.buildTarget.value = { workflowId: 'wf-1', source: 'run' };
			await nextTick();

			ctx.buildTarget.value = undefined;
			await nextTick();

			expect(ctx.openTabs.value).toEqual([]);
			expect(ctx.isPreviewVisible.value).toBe(false);
		});
	});

	describe('workflow drafts', () => {
		const fileA = 'src/workflows/a.workflow.ts';
		const fileB = 'src/workflows/b.workflow.ts';

		test('opens a building tab for the draft of a new workflow and shows it', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;

			ctx.drafts.value = { [fileA]: makeDraft(fileA) };
			await nextTick();

			const tab = ctx.openTabs.value
				.filter(isArtifactTab)
				.find((t) => t.id === ctx.activeTabId.value);
			expect(tab).toMatchObject({ type: 'workflow', name: `Draft ${fileA}`, building: true });
			expect(tab?.draft).toBe(true);
			expect(ctx.activeWorkflowId.value).toBeNull();
			expect(ctx.activeWorkflowDraft.value?.filePath).toBe(fileA);
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('stops the building state of a draft tab when the run stops', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			ctx.drafts.value = { [fileA]: makeDraft(fileA) };
			await nextTick();

			ctx.thread.isStreaming = false;
			await nextTick();

			const tab = ctx.openTabs.value.filter(isArtifactTab).find((t) => t.draft);
			expect(tab).toBeDefined();
			expect(tab?.building).toBeFalsy();
		});

		test('marks the building draft tab while the run waits on the user', async () => {
			const awaiting = ref(false);
			const ctx = setup({ isAwaitingUser: () => awaiting.value });
			ctx.thread.isStreaming = true;
			ctx.drafts.value = { [fileA]: makeDraft(fileA) };
			await nextTick();
			expect(ctx.openTabs.value.filter(isArtifactTab).find((t) => t.draft)?.waiting).toBeFalsy();

			awaiting.value = true;
			await nextTick();

			expect(ctx.openTabs.value.filter(isArtifactTab).find((t) => t.draft)).toMatchObject({
				building: true,
				waiting: true,
			});
		});

		test('shows the first draft of another file, even with a lower revision', async () => {
			const ctx = setup();
			ctx.drafts.value = { [fileA]: makeDraft(fileA, { revision: 3 }) };
			await nextTick();

			ctx.drafts.value = { ...ctx.drafts.value, [fileB]: makeDraft(fileB, { revision: 1 }) };
			await nextTick();

			expect(ctx.activeWorkflowDraft.value?.filePath).toBe(fileB);
		});

		test('shows the draft of a new run that starts its revisions again', async () => {
			const ctx = setup();
			ctx.drafts.value = { [fileA]: makeDraft(fileA, { revision: 3 }) };
			await nextTick();
			ctx.drafts.value = { ...ctx.drafts.value, [fileB]: makeDraft(fileB) };
			await nextTick();

			ctx.drafts.value = { ...ctx.drafts.value, [fileA]: makeDraft(fileA, { revision: 1 }) };
			await nextTick();

			expect(ctx.activeWorkflowDraft.value?.filePath).toBe(fileA);
		});

		test('opens a closed draft tab again when its next revision arrives', async () => {
			const ctx = setup();
			ctx.drafts.value = { [fileA]: makeDraft(fileA) };
			await nextTick();
			ctx.closeTab(ctx.activeTabId.value!);
			await nextTick();

			ctx.drafts.value = { [fileA]: makeDraft(fileA, { revision: 2 }) };
			await nextTick();

			const tab = ctx.openTabs.value
				.filter(isArtifactTab)
				.find((t) => t.id === ctx.activeTabId.value);
			expect(tab?.draft).toBe(true);
			expect(ctx.activeWorkflowDraft.value?.revision).toBe(2);
		});

		test('shows the draft of a saved workflow on that workflow tab', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');

			ctx.drafts.value = { [fileA]: makeDraft(fileA, { workflowId: 'wf-1' }) };
			await nextTick();

			expect(ctx.openTabs.value.map((t) => t.id)).toEqual(['wf-1']);
			expect(ctx.activeWorkflowId.value).toBe('wf-1');
			expect(ctx.activeWorkflowDraft.value?.filePath).toBe(fileA);
		});

		test('shows the saved workflow again when an edit run stops before it saves', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.drafts.value = { [fileA]: makeDraft(fileA, { workflowId: 'wf-1' }) };
			await nextTick();

			ctx.thread.isStreaming = false;
			await nextTick();

			expect(ctx.activeWorkflowId.value).toBe('wf-1');
			expect(ctx.activeWorkflowDraft.value).toBeUndefined();
		});

		test('does not show an unsaved edit draft when its workflow tab opens again', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.drafts.value = { [fileA]: makeDraft(fileA, { workflowId: 'wf-1' }) };
			await nextTick();
			ctx.thread.isStreaming = false;
			ctx.closeTab('wf-1');
			await nextTick();

			ctx.openTab({ type: 'workflow', id: 'wf-1', name: 'wf-1', icon: 'workflow' });
			await nextTick();

			expect(ctx.activeWorkflowId.value).toBe('wf-1');
			expect(ctx.activeWorkflowDraft.value).toBeUndefined();
		});

		test('keeps the draft of a new workflow after its run stops', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			ctx.drafts.value = { [fileA]: makeDraft(fileA) };
			await nextTick();

			ctx.thread.isStreaming = false;
			await nextTick();

			expect(ctx.activeWorkflowDraft.value?.filePath).toBe(fileA);
		});

		test('gives each new workflow its own draft tab', async () => {
			const ctx = setup();

			ctx.drafts.value = { [fileA]: makeDraft(fileA), [fileB]: makeDraft(fileB) };
			await nextTick();

			expect(ctx.openTabs.value.filter(isArtifactTab).filter((t) => t.draft)).toHaveLength(2);
		});

		test('keeps the tab the user picked while drafts of another workflow arrive', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			ctx.drafts.value = { [fileA]: makeDraft(fileA), [fileB]: makeDraft(fileB) };
			await nextTick();
			const tabA = ctx.openTabs.value.find((t) => t.name === `Draft ${fileA}`);
			ctx.selectTab(tabA!.id);

			ctx.drafts.value = { ...ctx.drafts.value, [fileB]: makeDraft(fileB, { revision: 2 }) };
			await nextTick();

			expect(ctx.activeTabId.value).toBe(tabA!.id);
		});

		test('moves an active draft tab to the saved workflow when the build saves it', async () => {
			const ctx = setup();
			ctx.drafts.value = { [fileA]: makeDraft(fileA) };
			await nextTick();

			registerWorkflow(ctx.thread, 'wf-1');
			ctx.drafts.value = { [fileA]: makeDraft(fileA, { savedWorkflowId: 'wf-1' }) };
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.openTabs.value.filter(isArtifactTab).some((t) => t.draft)).toBe(false);
			// The draft stays on screen until the saved canvas loads.
			expect(ctx.activeWorkflowDraft.value?.filePath).toBe(fileA);
		});

		test('dismisses a saved draft that is not on screen', async () => {
			const ctx = setup();
			ctx.drafts.value = { [fileA]: makeDraft(fileA), [fileB]: makeDraft(fileB) };
			await nextTick();
			const tabB = ctx.openTabs.value.find((t) => t.name === `Draft ${fileB}`);
			ctx.selectTab(tabB!.id);

			registerWorkflow(ctx.thread, 'wf-a');
			ctx.drafts.value = {
				...ctx.drafts.value,
				[fileA]: makeDraft(fileA, { savedWorkflowId: 'wf-a' }),
			};
			await nextTick();

			expect(ctx.dismissWorkflowDrafts).toHaveBeenCalledWith('wf-a');
		});

		test('never stores a draft tab as the active tab', async () => {
			vi.useFakeTimers();
			try {
				const save = vi.fn().mockResolvedValue(undefined);
				const ctx = setup({ tabsStorage: { load: vi.fn().mockResolvedValue(null), save } });
				await flushPromises();
				ctx.drafts.value = { [fileA]: makeDraft(fileA) };
				await nextTick();

				ctx.selectTab(ctx.activeTabId.value!);
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);

				expect(save).toHaveBeenCalledWith(expect.objectContaining({ tabs: [], activeTab: null }));
			} finally {
				vi.useRealTimers();
			}
		});

		test('never stores draft tabs', async () => {
			vi.useFakeTimers();
			try {
				const save = vi.fn().mockResolvedValue(undefined);
				const ctx = setup({ tabsStorage: { load: vi.fn().mockResolvedValue(null), save } });
				await flushPromises();
				registerWorkflow(ctx.thread, 'wf-1');
				ctx.drafts.value = { [fileA]: makeDraft(fileA) };
				await nextTick();

				ctx.selectTab('wf-1');
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);

				expect(save).toHaveBeenCalledWith(
					expect.objectContaining({
						tabs: [{ type: 'workflow', id: 'wf-1', name: 'Workflow wf-1' }],
					}),
				);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('openTabs', () => {
		test('derives tabs from resource registry', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1', 'My Workflow');
			registerDataTable(ctx.thread, 'dt-1', 'My Table', 'proj-1');
			registerAgent(ctx.thread, 'agent-1', 'SEO Auditor', 'project-1');

			expect(ctx.openTabs.value).toEqual([
				{
					id: 'wf-1',
					type: 'workflow',
					name: 'My Workflow',
					icon: 'workflow',
					projectId: undefined,
					building: false,
				},
				{
					id: 'dt-1',
					type: 'data-table',
					name: 'My Table',
					icon: 'table',
					projectId: 'proj-1',
					building: false,
				},
				{
					id: 'agent-1',
					type: 'agent',
					name: 'SEO Auditor',
					icon: 'robot',
					projectId: 'project-1',
					building: false,
				},
			]);
		});

		test('marks tabs as building while a live turn selected them', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerAgent(ctx.thread, 'agent-1', 'SEO Auditor', 'project-1');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						status: 'active',
						toolCalls: [
							makeToolCall({
								toolName: 'agent_builder_select_agent',
								result: { ok: true, agentId: 'agent-1' },
							}),
						],
					}),
				}),
			];

			const byId = new Map(ctx.openTabs.value.filter(isArtifactTab).map((t) => [t.id, t]));
			expect(byId.get('agent-1')?.building).toBe(true);
			expect(byId.get('wf-1')?.building).toBe(false);
		});

		test('marks a workflow tab as building while a build targets it, and clears when it completes', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');

			const build = makeToolCall({
				toolName: 'workflow_builder_build_workflow',
				args: { workflowId: 'wf-1' },
				isLoading: true,
			});
			ctx.thread.messages = [
				makeMessage({ agentTree: makeAgentNode({ status: 'active', toolCalls: [build] }) }),
			];

			expect(ctx.openTabs.value.filter(isArtifactTab)[0].building).toBe(true);

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						status: 'completed',
						toolCalls: [
							{ ...build, isLoading: false, result: { success: true, workflowId: 'wf-1' } },
						],
					}),
				}),
			];

			expect(ctx.openTabs.value.filter(isArtifactTab)[0].building).toBe(false);
		});

		test('excludes credential entries', () => {
			const ctx = setup();
			const registry = new Map<string, ResourceEntry>();
			registry.set('wf-1', { type: 'workflow', id: 'wf-1', name: 'WF' });
			registry.set('cred-1', { type: 'credential', id: 'cred-1', name: 'Cred' });
			ctx.thread.producedArtifacts = registry;

			expect(ctx.openTabs.value).toHaveLength(1);
			expect(ctx.openTabs.value[0].type).toBe('workflow');
		});
	});

	describe('selectTab / closePreview', () => {
		test('selectTab sets activeTabId', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');

			ctx.selectTab('wf-1');

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.activeWorkflowId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('records a workflow that the user opens in the recent workflows', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1', 'Orders', 'proj-1');
			registerDataTable(ctx.thread, 'dt-1', 'Orders table', 'proj-1');

			ctx.selectTab('wf-1');
			ctx.selectTab('dt-1');

			expect(useRecentWorkflowsStore().registerWorkflowOpen).toHaveBeenCalledExactlyOnceWith(
				'wf-1',
				'proj-1',
			);
		});

		test('records a workflow that the user opens while it is already on screen', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1', 'Orders', 'proj-1');
			ctx.selectTab('wf-1');
			vi.mocked(useRecentWorkflowsStore().registerWorkflowOpen).mockClear();

			expect(ctx.openWorkflowPreview('wf-1')).toBe(false);

			expect(useRecentWorkflowsStore().registerWorkflowOpen).toHaveBeenCalledExactlyOnceWith(
				'wf-1',
				'proj-1',
			);
		});

		test('closePreview hides the preview without clearing the selected tab', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.selectTab('wf-1');

			ctx.closePreview();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(false);
		});
	});

	describe('openWorkflowPreview', () => {
		test('sets activeWorkflowId and clears data table state', () => {
			const ctx = setup();
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.openDataTablePreview('dt-1', 'proj-1');

			ctx.openWorkflowPreview('wf-1');

			expect(ctx.activeWorkflowId.value).toBe('wf-1');
			expect(ctx.activeDataTableId.value).toBeNull();
			expect(ctx.activeDataTableProjectId.value).toBeNull();
		});

		test('makes isPreviewVisible true', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			expect(ctx.isPreviewVisible.value).toBe(false);

			ctx.openWorkflowPreview('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});
	});

	describe('showMentionedWorkflow', () => {
		function buildMessage(toolCallId: string, workflowId: string) {
			return makeMessage({
				agentTree: makeAgentNode({
					toolCalls: [
						makeToolCall({
							toolCallId,
							toolName: 'workflow_builder_build_workflow',
							result: { success: true, workflowId },
						}),
					],
				}),
			});
		}

		test('shows the tab, opens the preview, and records the open in the recent workflows', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1', 'Orders', 'proj-1');
			registerWorkflow(ctx.thread, 'wf-2', 'Leads', 'proj-1');
			ctx.selectTab('wf-1');
			vi.mocked(useRecentWorkflowsStore().registerWorkflowOpen).mockClear();

			expect(ctx.showMentionedWorkflow('wf-2')).toBe(true);

			expect(ctx.activeTabId.value).toBe('wf-2');
			expect(ctx.isPreviewVisible.value).toBe(true);
			expect(useRecentWorkflowsStore().registerWorkflowOpen).toHaveBeenCalledExactlyOnceWith(
				'wf-2',
				'proj-1',
			);
		});

		test('does not pin the tab, so the artifact the agent builds next takes over', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			// The send is in flight when the mention shows, so the agent counts as working.
			ctx.thread.isStreaming = true;
			ctx.showMentionedWorkflow('wf-2');
			expect(ctx.activeTabId.value).toBe('wf-2');

			ctx.thread.messages = [buildMessage('tc-1', 'wf-1')];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
		});

		test('leaves a tab the user picked while the agent works', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			ctx.thread.isStreaming = true;
			ctx.thread.messages = [buildMessage('tc-1', 'wf-1')];
			await nextTick();
			ctx.selectTab('wf-2');

			expect(ctx.showMentionedWorkflow('wf-1')).toBe(true);

			expect(ctx.activeTabId.value).toBe('wf-2');
		});

		test('opens a tab the user closed earlier in the thread again', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			ctx.selectTab('wf-2');
			ctx.closeTab('wf-1');
			expect(ctx.openTabs.value.map(({ id }) => id)).toEqual(['wf-2']);

			ctx.showMentionedWorkflow('wf-1');

			expect(ctx.openTabs.value.map(({ id }) => id)).toEqual(['wf-2', 'wf-1']);
			expect(ctx.activeTabId.value).toBe('wf-1');
		});

		test('does nothing for a workflow that has no tab', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');

			expect(ctx.showMentionedWorkflow('wf-missing')).toBe(false);

			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
			expect(useRecentWorkflowsStore().registerWorkflowOpen).not.toHaveBeenCalled();
		});
	});

	describe('activeWorkflowExecutionResult', () => {
		test('returns the latest verification execution for the active workflow', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.openWorkflowPreview('wf-1');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_verify_built_workflow',
								args: { workflowId: 'wf-1' },
								result: { executionId: 'exec-1', status: 'success' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeWorkflowExecutionResult.value).toEqual({
				executionId: 'exec-1',
				status: 'success',
			});
		});

		test('ignores execution results for inactive workflow tabs', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			ctx.openWorkflowPreview('wf-2');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'workflow_builder_verify_built_workflow',
								args: { workflowId: 'wf-1' },
								result: { executionId: 'exec-1', status: 'success' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeWorkflowExecutionResult.value).toBeUndefined();
		});
	});

	describe('openDataTablePreview', () => {
		test('sets data table state and clears workflow state', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			ctx.openWorkflowPreview('wf-1');

			ctx.openDataTablePreview('dt-1', 'proj-1');

			expect(ctx.activeDataTableId.value).toBe('dt-1');
			expect(ctx.activeDataTableProjectId.value).toBe('proj-1');
			expect(ctx.activeWorkflowId.value).toBeNull();
		});

		test('makes isPreviewVisible true', () => {
			const ctx = setup();
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			expect(ctx.isPreviewVisible.value).toBe(false);

			ctx.openDataTablePreview('dt-1', 'proj-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});
	});

	describe('openAgentPreview', () => {
		test('sets agent state and clears workflow/data table state', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			registerAgent(ctx.thread, 'agent-1', 'SEO Auditor', 'project-1');
			ctx.openWorkflowPreview('wf-1');

			ctx.openAgentPreview('agent-1', 'project-1');

			expect(ctx.activeAgentId.value).toBe('agent-1');
			expect(ctx.activeAgentProjectId.value).toBe('project-1');
			expect(ctx.activeWorkflowId.value).toBeNull();
			expect(ctx.activeDataTableId.value).toBeNull();
			expect(ctx.activeDataTableProjectId.value).toBeNull();
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('opens an agent that is not a produced artifact', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.thread.resourceNameIndex = new Map([
				[
					'support agent',
					{
						type: 'agent',
						id: 'agent-linked',
						name: 'Support Agent',
						projectId: 'project-linked',
					},
				],
			]);

			ctx.openAgentPreview('agent-linked', 'project-linked');

			expect(ctx.activeAgentId.value).toBe('agent-linked');
			expect(ctx.activeAgentProjectId.value).toBe('project-linked');
			expect(ctx.openTabs.value).toContainEqual(
				expect.objectContaining({
					id: 'agent-linked',
					name: 'Support Agent',
					projectId: 'project-linked',
				}),
			);
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('uses produced artifact data when a linked agent enters the registry', () => {
			const ctx = setup();
			ctx.openAgentPreview('agent-linked', 'project-linked');

			registerAgent(ctx.thread, 'agent-linked', 'Registered Agent', 'project-registered');

			expect(ctx.activeAgentId.value).toBe('agent-linked');
			expect(ctx.activeAgentProjectId.value).toBe('project-registered');
			expect(ctx.openTabs.value).toEqual([
				expect.objectContaining({
					id: 'agent-linked',
					name: 'Registered Agent',
					projectId: 'project-registered',
				}),
			]);
		});
	});

	describe('thread switch (route.params.threadId change)', () => {
		test('keeps the active preview on thread switch', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.openWorkflowPreview('wf-1');

			ctx.route.params.threadId = 'thread-2';
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.activeWorkflowId.value).toBe('wf-1');
			expect(ctx.activeDataTableId.value).toBeNull();
			expect(ctx.activeDataTableProjectId.value).toBeNull();
		});
	});

	describe('auto-open on build result', () => {
		test('auto-opens canvas when streaming and build result appears', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-new');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-build',
								toolName: 'workflow_builder_build_workflow',
								result: { success: true, workflowId: 'wf-new' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeWorkflowId.value).toBe('wf-new');
			// The agent opened it, not the user.
			expect(useRecentWorkflowsStore().registerWorkflowOpen).not.toHaveBeenCalled();
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('does not auto-open while hydrating historical messages', async () => {
			const ctx = setup();
			// Simulate the loadHistoricalMessages window: artifacts that surface
			// as part of past data shouldn't pop the preview panel.
			ctx.thread.isHydratingThread = true;

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-build',
								toolName: 'workflow_builder_build_workflow',
								result: { success: true, workflowId: 'wf-historical' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('switches to latest artifact when a new workflow is built while viewing different artifact', async () => {
			const ctx = setup();
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.openDataTablePreview('dt-1', 'proj-1');
			ctx.thread.isStreaming = true;

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-build',
								toolName: 'workflow_builder_build_workflow',
								result: { success: true, workflowId: 'wf-1' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			// Should switch to the newly built workflow
			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.activeWorkflowId.value).toBe('wf-1');
		});

		test('increments workflowRefreshKey on each build', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');
			const initialKey = ctx.workflowRefreshKey.value;

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-1',
								toolName: 'workflow_builder_build_workflow',
								result: { success: true, workflowId: 'wf-1' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.workflowRefreshKey.value).toBe(initialKey + 1);
		});
	});

	describe('auto-refresh on workflow update (workflows action=update / restore-version)', () => {
		test('opens and refreshes the updated workflow when another tab is active', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			ctx.selectTab('wf-2');
			const initialKey = ctx.workflowRefreshKey.value;

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-update',
								toolName: 'workflow_builder_workflows',
								args: { action: 'update', workflowId: 'wf-1' },
								result: { success: true, workflowId: 'wf-1' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.activeWorkflowId.value).toBe('wf-1');
			expect(ctx.workflowRefreshKey.value).toBe(initialKey + 1);
		});

		test('opens and refreshes after a successful update when no preview is active', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			const initialKey = ctx.workflowRefreshKey.value;

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-update',
								toolName: 'workflow_builder_workflows',
								args: { action: 'update', workflowId: 'wf-1' },
								result: { success: true },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.activeWorkflowId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
			expect(ctx.workflowRefreshKey.value).toBe(initialKey + 1);
		});

		test('does not open or refresh updates while hydrating historical messages', async () => {
			const ctx = setup();
			ctx.thread.isHydratingThread = true;
			registerWorkflow(ctx.thread, 'wf-1');
			const initialKey = ctx.workflowRefreshKey.value;

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-update',
								toolName: 'workflow_builder_workflows',
								args: { action: 'update', workflowId: 'wf-1' },
								result: { success: true },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
			expect(ctx.workflowRefreshKey.value).toBe(initialKey);
		});

		test('refreshes after a build is followed by a partial update on the same workflow', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');

			// Initial build: opens + refreshes the tab.
			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-build',
								toolName: 'workflow_builder_build_workflow',
								result: { success: true, workflowId: 'wf-1' },
							}),
						],
					}),
				}),
			];
			await nextTick();
			const keyAfterBuild = ctx.workflowRefreshKey.value;
			expect(ctx.activeTabId.value).toBe('wf-1');

			// Agent then applies a partial update to the same workflow via `workflows`.
			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-build',
								toolName: 'workflow_builder_build_workflow',
								result: { success: true, workflowId: 'wf-1' },
							}),
							makeToolCall({
								toolCallId: 'tc-update',
								toolName: 'workflow_builder_workflows',
								args: { action: 'update', workflowId: 'wf-1' },
								result: { success: true, workflowId: 'wf-1' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.workflowRefreshKey.value).toBe(keyAfterBuild + 1);
		});
	});

	describe('auto-open on workflow read', () => {
		function readMessage(toolName: string, result: unknown, isLoading = false, action?: string) {
			return makeMessage({
				agentTree: makeAgentNode({
					toolCalls: [
						makeToolCall({
							toolCallId: 'tc-read',
							toolName,
							args: { workflowId: 'wf-1', action },
							result,
							isLoading,
						}),
					],
				}),
			});
		}

		test.each([
			['get_workflow_as_code', { workflowId: 'wf-1', name: 'Saved', code: '' }, undefined],
			['get_workflow', { id: 'wf-1', name: 'Saved', nodes: [] }, undefined],
			['workflows', { id: 'wf-1', name: 'Saved', nodes: [] }, 'get'],
		])('opens the workflow that the agent reads with %s', async (toolName, result, action) => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');

			ctx.thread.messages = [readMessage(toolName, result, false, action)];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test.each([
			['a list', 'list_workflows', { workflows: [{ id: 'wf-1', name: 'Saved' }] }, false],
			['a read that is not found', 'get_workflow', { workflowId: 'wf-1', found: false }, false],
			['a read that fails', 'get_workflow_as_code', { workflowId: 'wf-1', error: 'No' }, false],
			['a read that still runs', 'get_workflow_as_code', { workflowId: 'wf-1' }, true],
		])('does not open a workflow after %s', async (_, toolName, result, isLoading) => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');

			ctx.thread.messages = [readMessage(toolName, result, isLoading)];
			await nextTick();

			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('shows the built workflow when a read and a build arrive in one update', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-read',
								toolName: 'get_workflow_as_code',
								args: { workflowId: 'wf-2' },
								result: { workflowId: 'wf-2', name: 'Workflow wf-2', code: '' },
							}),
							makeToolCall({
								toolCallId: 'tc-build',
								toolName: 'workflow_builder_build_workflow',
								result: { success: true, workflowId: 'wf-1' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
		});

		test('keeps the read workflow open when the thread messages clear', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.thread.messages = [readMessage('get_workflow', { id: 'wf-1', name: 'Saved', nodes: [] })];
			await nextTick();

			ctx.thread.messages = [];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
		});

		test('does not open a read while hydrating historical messages', async () => {
			const ctx = setup();
			ctx.thread.isHydratingThread = true;
			registerWorkflow(ctx.thread, 'wf-1');

			ctx.thread.messages = [readMessage('get_workflow_as_code', { workflowId: 'wf-1' })];
			await nextTick();

			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});
	});

	describe('auto-open agent preview', () => {
		test.each([
			{
				label: 'creates an Agent',
				toolName: AGENT_BUILDER_TOOL_NAMES.SELECT_AGENT,
				result: { ok: true, agentId: 'agent-7', projectId: 'p1', agentChange: 'created' },
			},
			{
				label: 'changes an Agent config',
				toolName: AGENT_BUILDER_TOOL_NAMES.WRITE_CONFIG,
				result: { ok: true, agentId: 'agent-7', projectId: 'p1', configMutated: true },
			},
		])(
			'auto-opens preview when an orchestrator builder tool $label',
			async ({ toolName, result }) => {
				const ctx = setup();
				registerAgent(ctx.thread, 'agent-7', 'Support Agent', 'p1');

				ctx.thread.messages = [
					makeMessage({
						agentTree: makeAgentNode({
							toolCalls: [makeToolCall({ toolCallId: 'tc-builder', toolName, result })],
						}),
					}),
				];
				await nextTick();

				expect(ctx.activeTabId.value).toBe('agent-7');
				expect(ctx.isPreviewVisible.value).toBe(true);
			},
		);

		test('auto-opens when the orchestrator selects an existing Agent', async () => {
			const ctx = setup();
			registerAgent(ctx.thread, 'agent-7', 'Support Agent', 'p1');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-select',
								toolName: AGENT_BUILDER_TOOL_NAMES.SELECT_AGENT,
								result: { ok: true, agentId: 'agent-7', projectId: 'p1', agentChange: 'none' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('agent-7');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});
	});

	describe('auto-open data table preview', () => {
		test('auto-opens data table preview when streaming', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerDataTable(ctx.thread, 'dt-1', 'Test Table');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-create-dt',
								toolName: 'data_tables',
								args: { action: 'create' },
								result: { table: { id: 'dt-1', name: 'Test Table' } },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeDataTableId.value).toBe('dt-1');
			expect(ctx.activeWorkflowId.value).toBeNull();
		});

		test.each(['schema', 'query'] as const)(
			'auto-opens data table preview after %s inspection',
			async (action) => {
				const ctx = setup();
				ctx.thread.isStreaming = true;
				registerDataTable(ctx.thread, 'dt-inspect', 'Inspect Table', 'proj-9');

				ctx.thread.messages = [
					makeMessage({
						agentTree: makeAgentNode({
							toolCalls: [
								makeToolCall({
									toolCallId: `tc-${action}-dt`,
									toolName: 'data_tables',
									args: { action, dataTableId: 'Inspect Table' },
									result: {
										dataTableId: 'dt-inspect',
										dataTableName: 'Inspect Table',
										projectId: 'proj-9',
										...(action === 'schema' ? { columns: [] } : { count: 0, data: [] }),
									},
								}),
							],
						}),
					}),
				];
				await nextTick();

				expect(ctx.activeDataTableId.value).toBe('dt-inspect');
				expect(ctx.activeDataTableProjectId.value).toBe('proj-9');
				expect(ctx.activeWorkflowId.value).toBeNull();
			},
		);

		test('does not auto-open data table preview while hydrating', async () => {
			const ctx = setup();
			ctx.thread.isHydratingThread = true;

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-create-dt',
								toolName: 'data_tables',
								args: { action: 'create' },
								result: { table: { id: 'dt-1', name: 'Test Table' } },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeDataTableId.value).toBeNull();
		});

		test('looks up projectId from producedArtifacts', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			registerDataTable(ctx.thread, 'dt-1', 'Test Table', 'proj-42');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-create-dt',
								toolName: 'data_tables',
								args: { action: 'create' },
								result: { table: { id: 'dt-1', name: 'Test Table' } },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeDataTableProjectId.value).toBe('proj-42');
		});

		test('increments dataTableRefreshKey on each data table update', async () => {
			const ctx = setup();
			ctx.thread.isStreaming = true;
			const initialKey = ctx.dataTableRefreshKey.value;

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-create-dt',
								toolName: 'data_tables',
								args: { action: 'create' },
								result: { table: { id: 'dt-1' } },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.dataTableRefreshKey.value).toBe(initialKey + 1);
		});
	});

	describe('auto-open app preview', () => {
		const app = { id: 'app-1', name: 'Todos', projectId: 'project-1' };

		function appCall(
			toolCallId: string,
			toolName: string,
			args: Record<string, unknown> = {},
			result: Record<string, unknown> = { app, versionId: 'v1' },
		) {
			return makeMessage({
				agentTree: makeAgentNode({
					toolCalls: [makeToolCall({ toolCallId, toolName, args, result })],
				}),
			});
		}

		const openAppCall = (toolCallId: string, result: Record<string, unknown> = {}) =>
			appCall(toolCallId, 'open_app', { appId: app.id }, { path: 'apps/app-1', ...result });

		function registerApp(thread: MockThread) {
			const nextProduced = new Map(thread.producedArtifacts);
			nextProduced.set(app.id, { type: 'app', ...app });
			thread.producedArtifacts = nextProduced;
		}

		test('opens an app when the assistant opens it, not when it creates it, and reloads it on each commit', async () => {
			const ctx = setup();
			registerApp(ctx.thread);

			ctx.thread.messages = [appCall('tc-create', 'create_app')];
			await nextTick();

			expect(ctx.isPreviewVisible.value).toBe(false);

			ctx.thread.messages = [...ctx.thread.messages, openAppCall('tc-open')];
			await nextTick();

			expect(ctx.activeApp.value).toEqual({ id: 'app-1', projectId: 'project-1' });
			expect(ctx.isPreviewVisible.value).toBe(true);
			const initialKey = ctx.appRefreshKey.value;

			ctx.thread.messages = [
				...ctx.thread.messages,
				appCall('tc-commit', 'commit_app', { appId: 'app-1' }),
			];
			await nextTick();

			expect(ctx.appRefreshKey.value).toBe(initialKey + 1);
		});

		const bindAppCall = (toolCallId: string, result: Record<string, unknown>) =>
			appCall(toolCallId, 'bind_app_resource', { appId: app.id }, { bindings: [], ...result });

		test('marks the app versions that the assistant wrote on a new app as seen', async () => {
			useUsersStore().currentUserId = 'user-new-app';
			const ctx = setup();
			registerApp(ctx.thread);
			const { hasSeen } = useSeenAppPreviewVersions();

			ctx.thread.messages = [
				appCall(
					'tc-commit',
					'commit_app',
					{ appId: app.id },
					{ app, baseVersionId: null, versionId: 'v1' },
				),
			];
			await nextTick();
			expect(hasSeen('v1')).toBe(true);

			ctx.thread.messages = [
				...ctx.thread.messages,
				bindAppCall('tc-bind', { baseVersionId: 'v1', versionId: 'v2' }),
			];
			await nextTick();
			expect(hasSeen('v2')).toBe(true);
		});

		test('marks a version that the assistant wrote on a seen version as seen', async () => {
			useUsersStore().currentUserId = 'user-seen-base';
			const { hasSeen, markSeen } = useSeenAppPreviewVersions();
			markSeen('v1');
			const ctx = setup();
			registerApp(ctx.thread);

			ctx.thread.messages = [
				appCall(
					'tc-commit',
					'commit_app',
					{ appId: app.id },
					{ app, baseVersionId: 'v1', versionId: 'v2' },
				),
			];
			await nextTick();

			expect(hasSeen('v2')).toBe(true);
		});

		test('does not mark a version as seen when its base was not seen or is unknown', async () => {
			useUsersStore().currentUserId = 'user-unseen-base';
			const ctx = setup();
			registerApp(ctx.thread);
			const { hasSeen } = useSeenAppPreviewVersions();

			ctx.thread.messages = [
				appCall(
					'tc-commit',
					'commit_app',
					{ appId: app.id },
					{ app, baseVersionId: 'v1', versionId: 'v2' },
				),
				bindAppCall('tc-bind', { baseVersionId: 'v2', versionId: 'v3' }),
				appCall('tc-old', 'commit_app', { appId: app.id }, { app, versionId: 'v4' }),
			];
			await nextTick();

			expect(hasSeen('v2')).toBe(false);
			expect(hasSeen('v3')).toBe(false);
			expect(hasSeen('v4')).toBe(false);
		});

		test('does not open an app the assistant only read', async () => {
			const ctx = setup();
			registerApp(ctx.thread);

			ctx.thread.messages = [appCall('tc-get', 'get_app', { appId: 'app-1' })];
			await nextTick();

			expect(ctx.activeApp.value).toBeNull();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('does not open an app folder that was open already', async () => {
			const ctx = setup();
			registerApp(ctx.thread);

			ctx.thread.messages = [openAppCall('tc-open', { alreadyOpen: true })];
			await nextTick();

			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('shows an opened app once its tab joins the thread', async () => {
			const ctx = setup();

			ctx.thread.messages = [openAppCall('tc-open')];
			await nextTick();
			registerApp(ctx.thread);
			await nextTick();

			expect(ctx.activeApp.value).toEqual({ id: 'app-1', projectId: 'project-1' });
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('opens an app linked to the thread', async () => {
			const ctx = setup({ initialAppId: () => app.id });
			registerApp(ctx.thread);
			await nextTick();

			expect(ctx.activeApp.value).toEqual({ id: 'app-1', projectId: 'project-1' });
			expect(ctx.isPreviewVisible.value).toBe(true);
		});
	});

	describe('auto-open skill preview', () => {
		function skillsCall(
			toolCallId: string,
			args: Record<string, unknown>,
			result: Record<string, unknown>,
		) {
			return makeMessage({
				agentTree: makeAgentNode({
					toolCalls: [makeToolCall({ toolCallId, toolName: 'skills', args, result })],
				}),
			});
		}

		test('opens a skill the assistant created', async () => {
			const ctx = setup();
			registerSkill(ctx.thread, 'skill-1', 'Brand voice');

			ctx.thread.messages = [
				skillsCall(
					'tc-create-skill',
					{ action: 'create', scope: 'instance' },
					{ success: true, skill: { id: 'skill-1', name: 'Brand voice' } },
				),
			];
			await nextTick();

			expect(ctx.activeSkillId.value).toBe('skill-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('opens a skill the assistant saved and reloads it on the next save', async () => {
			const ctx = setup();
			registerSkill(ctx.thread, 'skill-1', 'Brand voice');
			const initialKey = ctx.skillRefreshKey.value;

			ctx.thread.messages = [
				skillsCall(
					'tc-update-1',
					{ action: 'update', skillId: 'skill-1' },
					{ success: true, saved: { id: 'skill-1', name: 'Brand voice', created: true } },
				),
			];
			await nextTick();
			expect(ctx.activeSkillId.value).toBe('skill-1');
			expect(ctx.skillRefreshKey.value).toBe(initialKey + 1);

			ctx.thread.messages = [
				...ctx.thread.messages,
				skillsCall(
					'tc-update-2',
					{ action: 'update', skillId: 'skill-1' },
					{ success: true, saved: { id: 'skill-1', name: 'Brand voice', created: true } },
				),
			];
			await nextTick();
			expect(ctx.skillRefreshKey.value).toBe(initialKey + 2);
		});

		test('keeps refresh keys specific to the skill the assistant saved', async () => {
			const ctx = setup();
			registerSkill(ctx.thread, 'skill-1', 'Brand voice');
			registerSkill(ctx.thread, 'skill-2', 'Other skill');
			ctx.openSkillPreview('skill-1');
			const initialKey = ctx.skillRefreshKey.value;

			ctx.thread.messages = [
				skillsCall(
					'tc-update-other-skill',
					{ action: 'update', skillId: 'skill-2' },
					{ success: true, saved: { id: 'skill-2', name: 'Other skill', created: true } },
				),
			];
			await nextTick();
			expect(ctx.activeSkillId.value).toBe('skill-2');
			expect(ctx.skillRefreshKey.value).toBe(initialKey + 1);

			ctx.openSkillPreview('skill-1');
			expect(ctx.skillRefreshKey.value).toBe(initialKey);
			ctx.openSkillPreview('skill-2');
			expect(ctx.skillRefreshKey.value).toBe(initialKey + 1);
		});

		test.each([
			['list', { action: 'list' }, { count: 1, skills: [{ id: 'skill-1', name: 'Brand voice' }] }],
			['get', { action: 'get', skillId: 'skill-1' }, { id: 'skill-1', name: 'Brand voice' }],
			[
				'denied create',
				{ action: 'create' },
				{ success: false, denied: true, reason: 'User denied the action' },
			],
			[
				'refused update',
				{ action: 'update', skillId: 'skill-1' },
				{ success: false, refused: true, reason: 'No permission' },
			],
			['delete', { action: 'delete', skillId: 'skill-1' }, { success: true, skillId: 'skill-1' }],
		])('does not open a skill after a %s call', async (_label, args, result) => {
			const ctx = setup();
			registerSkill(ctx.thread, 'skill-1', 'Brand voice');

			ctx.thread.messages = [skillsCall('tc-skill', args, result)];
			await nextTick();

			expect(ctx.activeSkillId.value).toBeNull();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('does not open a skill while hydrating', async () => {
			const ctx = setup();
			ctx.thread.isHydratingThread = true;
			registerSkill(ctx.thread, 'skill-1', 'Brand voice');

			ctx.thread.messages = [
				skillsCall(
					'tc-create-skill',
					{ action: 'create' },
					{ success: true, skill: { id: 'skill-1', name: 'Brand voice' } },
				),
			];
			await nextTick();

			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('openSkillPreview shows the skill tab', () => {
			const ctx = setup();
			registerSkill(ctx.thread, 'skill-1', 'Brand voice');

			expect(ctx.openSkillPreview('skill-1')).toBe(true);
			expect(ctx.activeSkillId.value).toBe('skill-1');
			expect(ctx.openSkillPreview('skill-1')).toBe(false);
		});

		test('openAppPreview does not switch to an app without a tab', () => {
			const ctx = setup();

			expect(ctx.openAppPreview('app-unknown')).toBe(false);
			expect(ctx.activeTabId.value).toBeUndefined();
		});
	});

	describe('custom MCP server preview', () => {
		function untrusted(result: Record<string, unknown>) {
			return {
				type: 'content',
				value: [
					{
						type: 'text',
						text: `<untrusted_data source="tool:custom-mcp-servers">\n${JSON.stringify(result)}\n</untrusted_data>`,
					},
				],
			};
		}

		const SERVER = { id: 'srv-1', name: 'Marketing tools', projectId: 'project-1' };

		function registerMcpServer(
			thread: MockThread,
			id: string,
			name = 'Marketing tools',
			projectId = 'project-1',
		) {
			thread.producedArtifacts.set(id, { type: 'mcp-server', id, name, projectId });
		}

		test('opens initialMcpServerId on arrival with its mcp icon', async () => {
			const ctx = setup({ initialMcpServerId: () => 'srv-1' });
			registerMcpServer(ctx.thread, 'srv-1');
			await nextTick();

			expect(ctx.isPreviewVisible.value).toBe(true);
			expect(ctx.activeMcpServer.value).toEqual({ id: 'srv-1', projectId: 'project-1' });
			expect(ctx.openTabs.value[0]?.icon).toBe('mcp');
		});

		test('refreshes the active server tab on each live mutation, including out-of-order approvals', async () => {
			const ctx = setup({ initialMcpServerId: () => 'srv-1' });
			registerMcpServer(ctx.thread, 'srv-1');
			await nextTick();
			expect(ctx.mcpServerRefreshKey.value).toBe(0);

			const first = makeToolCall({
				toolCallId: 'tc-first',
				toolName: 'custom-mcp-servers',
				args: { action: 'add-tools', serverId: 'srv-1', workflowIds: ['wf-1'] },
				isLoading: true,
				result: undefined,
			});
			const second = makeToolCall({
				toolCallId: 'tc-second',
				toolName: 'custom-mcp-servers',
				args: { action: 'add-tools', serverId: 'srv-1', workflowIds: ['wf-2'] },
				isLoading: true,
				result: undefined,
			});
			ctx.thread.messages = [
				makeMessage({ agentTree: makeAgentNode({ toolCalls: [first, second] }) }),
			];
			await nextTick();
			expect(ctx.mcpServerRefreshKey.value).toBe(0);

			const [liveFirst, liveSecond] = ctx.thread.messages[0].agentTree!.toolCalls;
			// Second approval finishes first
			liveSecond.result = untrusted({
				success: true,
				serverMutated: true,
				server: SERVER,
				tools: [],
			});
			liveSecond.isLoading = false;
			await nextTick();
			expect(ctx.mcpServerRefreshKey.value).toBe(1);

			// First approval finishes second
			liveFirst.result = untrusted({
				success: true,
				serverMutated: true,
				server: SERVER,
				tools: [],
			});
			liveFirst.isLoading = false;
			await nextTick();
			expect(ctx.mcpServerRefreshKey.value).toBe(2);
		});

		test('keeps a built workflow in a new tab next to the server tab until the next server change', async () => {
			const ctx = setup({ initialMcpServerId: () => 'srv-1' });
			ctx.thread.isStreaming = true;
			registerMcpServer(ctx.thread, 'srv-1');
			await nextTick();
			expect(ctx.activeMcpServer.value).toEqual({ id: 'srv-1', projectId: 'project-1' });

			registerWorkflow(ctx.thread, 'wf-new', 'Lookup order', 'project-1');
			const build = makeToolCall({
				toolCallId: 'tc-build',
				toolName: 'workflow_builder_build_workflow',
				result: { success: true, workflowId: 'wf-new' },
			});
			ctx.thread.messages = [makeMessage({ agentTree: makeAgentNode({ toolCalls: [build] }) })];
			await nextTick();

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['srv-1', 'wf-new']);
			expect(ctx.activeWorkflowId.value).toBe('wf-new');
			expect(ctx.mcpServerRefreshKey.value).toBe(0);

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							build,
							makeToolCall({
								toolCallId: 'tc-add',
								toolName: 'custom-mcp-servers',
								args: { action: 'add-tools', serverId: 'srv-1', workflowIds: ['wf-new'] },
								result: untrusted({
									success: true,
									serverMutated: true,
									server: SERVER,
									tools: [],
								}),
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['srv-1', 'wf-new']);
			expect(ctx.activeMcpServer.value).toEqual({ id: 'srv-1', projectId: 'project-1' });
			expect(ctx.mcpServerRefreshKey.value).toBe(1);
		});

		test('does not refresh or pop a server tab during hydration', async () => {
			const ctx = setup();
			ctx.thread.isHydratingThread = true;
			registerMcpServer(ctx.thread, 'srv-1');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-old',
								toolName: 'custom-mcp-servers',
								args: { action: 'add-tools', serverId: 'srv-1', workflowIds: ['wf-1'] },
								result: untrusted({
									success: true,
									serverMutated: true,
									server: SERVER,
									tools: [],
								}),
							}),
						],
					}),
				}),
			];
			ctx.thread.isHydratingThread = false;
			await nextTick();

			expect(ctx.isPreviewVisible.value).toBe(false);
			expect(ctx.mcpServerRefreshKey.value).toBe(0);
		});

		test('closes the server tab when the Assistant deletes the server', async () => {
			const ctx = setup({ initialMcpServerId: () => 'srv-1' });
			registerMcpServer(ctx.thread, 'srv-1');
			await nextTick();
			expect(ctx.activeMcpServer.value).toEqual({ id: 'srv-1', projectId: 'project-1' });

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-del',
								toolName: 'custom-mcp-servers',
								args: { action: 'delete', serverId: 'srv-1' },
								result: untrusted({ success: true, serverMutated: true, serverId: 'srv-1' }),
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeMcpServer.value).toBeNull();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('closes a stored server tab when the thread loads with a finished delete of the server', async () => {
			const save = vi.fn().mockResolvedValue(undefined);
			const ctx = setup({
				tabsStorage: {
					load: vi.fn().mockResolvedValue({
						tabs: [
							{ type: 'mcp-server', id: 'srv-1', name: 'Marketing tools', projectId: 'project-1' },
						],
						closedTabs: [],
						activeTab: { type: 'mcp-server', id: 'srv-1' },
						previewOpen: true,
					}),
					save,
				},
			});
			ctx.thread.isHydratingThread = true;
			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-del',
								toolName: 'custom-mcp-servers',
								args: { action: 'delete', serverId: 'srv-1' },
								result: untrusted({ success: true, serverMutated: true, serverId: 'srv-1' }),
							}),
						],
					}),
				}),
			];
			await nextTick();
			ctx.thread.isHydratingThread = false;
			await flushPromises();

			expect(ctx.openTabs.value).toEqual([]);
			expect(ctx.activeMcpServer.value).toBeNull();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('labels the server tab with the name from the server page until a live rename', async () => {
			const ctx = setup({ initialMcpServerId: () => 'srv-1' });
			registerMcpServer(ctx.thread, 'srv-1', 'Sales');
			await nextTick();

			ctx.renameMcpServerTab('srv-1', 'Sales tools');
			expect(ctx.openTabs.value[0]?.name).toBe('Sales tools');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-rename',
								toolName: 'custom-mcp-servers',
								args: { action: 'update', serverId: 'srv-1', name: 'Revenue' },
								result: untrusted({
									success: true,
									serverMutated: true,
									server: { id: 'srv-1', name: 'Revenue', projectId: 'project-1' },
								}),
							}),
						],
					}),
				}),
			];
			registerMcpServer(ctx.thread, 'srv-1', 'Revenue');
			await nextTick();

			expect(ctx.openTabs.value[0]?.name).toBe('Revenue');
		});

		test('does not select initialMcpServerId when the server is absent from producedArtifacts', async () => {
			const ctx = setup({ initialMcpServerId: () => 'srv-1' });
			await nextTick();

			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('does not select initialMcpServerId when the server tab is stored as closed', async () => {
			const ctx = setup({
				initialMcpServerId: () => 'srv-1',
				tabsStorage: {
					load: vi.fn().mockResolvedValue({
						tabs: [],
						closedTabs: [{ type: 'mcp-server', id: 'srv-1' }],
						activeTab: null,
						previewOpen: false,
					}),
					save: vi.fn().mockResolvedValue(undefined),
				},
			});
			registerMcpServer(ctx.thread, 'srv-1');
			await flushPromises();

			expect(ctx.openTabs.value).toEqual([]);
			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('openMcpServerPreview switches to an existing tab or opens a known server by id', () => {
			const ctx = setup();
			ctx.thread.resourceNameIndex.set('marketing tools', {
				type: 'mcp-server',
				id: 'srv-1',
				name: 'Marketing tools',
				projectId: 'project-1',
			});

			expect(ctx.openMcpServerPreview('srv-1', 'project-1')).toBe(true);
			expect(ctx.activeMcpServer.value).toEqual({ id: 'srv-1', projectId: 'project-1' });
			expect(ctx.openMcpServerPreview('srv-1', 'project-1')).toBe(false);
		});
	});

	describe('close data table on delete', () => {
		test('closes data table preview when active table is deleted', async () => {
			const ctx = setup();
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			ctx.openDataTablePreview('dt-1', 'proj-1');
			expect(ctx.activeDataTableId.value).toBe('dt-1');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'data_tables',
								args: { action: 'delete', dataTableId: 'dt-1' },
								result: { success: true },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeDataTableId.value).toBeNull();
		});

		test('closes data table preview when a batch deletes the active table', async () => {
			const ctx = setup();
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			ctx.openDataTablePreview('dt-1', 'proj-1');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'change_data_tables',
								args: { changes: [] },
								result: {
									success: true,
									applied: [
										{
											index: 0,
											action: 'delete',
											table: { id: 'dt-1', name: 'Table' },
											result: {},
										},
										{
											index: 1,
											action: 'delete',
											table: { id: 'dt-2', name: 'Other' },
											result: {},
										},
									],
									skipped: [],
								},
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeDataTableId.value).toBeNull();
		});

		test('does not close preview when a different table is deleted', async () => {
			const ctx = setup();
			registerDataTable(ctx.thread, 'dt-1', 'Table 1', 'proj-1');
			ctx.openDataTablePreview('dt-1', 'proj-1');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'data_tables',
								args: { action: 'delete', dataTableId: 'dt-other' },
								result: { success: true },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeDataTableId.value).toBe('dt-1');
		});

		test('falls back to first remaining tab when active table is deleted', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			ctx.openDataTablePreview('dt-1', 'proj-1');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolName: 'data_tables',
								args: { action: 'delete', dataTableId: 'dt-1' },
								result: { success: true },
							}),
						],
					}),
				}),
			];
			await nextTick();

			// Should fall back to the remaining workflow tab
			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.activeWorkflowId.value).toBe('wf-1');
		});
	});

	describe('resource attachment auto-open', () => {
		test('ignores an attached parent workflow that has no artifact tab', async () => {
			const ctx = setup();
			ctx.thread.messages = [
				makeMessage({
					role: 'user',
					attachments: [
						{
							type: 'nodes',
							workflowId: 'missing-workflow',
							workflowName: 'Missing workflow',
							sets: [{ nodes: [{ id: 'n1' }] }],
						},
					],
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('opens the parent workflow from an attached node mention', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1', 'Orders');
			ctx.thread.messages = [
				makeMessage({
					role: 'user',
					attachments: [
						{
							type: 'nodes',
							workflowId: 'wf-1',
							workflowName: 'Orders',
							sets: [{ nodes: [{ id: 'n1', name: 'Validate' }] }],
						},
					],
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('opens attached agent when no active tab is set', async () => {
			const ctx = setup();
			registerAgent(ctx.thread, 'agent-1', 'Support Agent', 'proj-1');

			ctx.thread.messages = [
				makeMessage({
					role: 'user',
					attachments: [
						{
							type: 'agent',
							id: 'agent-1',
							name: 'Support Agent',
							projectId: 'proj-1',
						},
					],
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('agent-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('opens a pending workflow attachment on arrival', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1', 'FAQ Responder');
			ctx.thread.pendingWorkflowAttachment = {
				type: 'workflow',
				id: 'wf-1',
				name: 'FAQ Responder',
			};
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('restores the attached agent instead of an earlier helper workflow', async () => {
			const ctx = setup();
			ctx.thread.isHydratingThread = true;
			registerWorkflow(ctx.thread, 'workflow-1', 'Helper workflow');
			registerAgent(ctx.thread, 'agent-1', 'Support Agent', 'proj-1');
			ctx.thread.messages = [
				makeMessage({
					role: 'user',
					attachments: [
						{
							type: 'agent',
							id: 'agent-1',
							name: 'Support Agent',
							projectId: 'proj-1',
						},
					],
				}),
			];
			ctx.thread.isHydratingThread = false;
			await nextTick();

			expect(ctx.activeTabId.value).toBe('agent-1');
			expect(ctx.activeAgentId.value).toBe('agent-1');
		});
	});

	describe('isPreviewVisible', () => {
		test('is true when workflow is active', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.openWorkflowPreview('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('is true when data table is active', () => {
			const ctx = setup();
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			ctx.openDataTablePreview('dt-1', 'proj-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('is false when nothing is active', () => {
			const ctx = setup();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});
	});

	describe('tab guard', () => {
		test('falls back to first tab when active tab is removed from registry', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2', 'Second Workflow');
			ctx.selectTab('wf-2');
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-2');

			// Remove wf-2 from registry, keeping wf-1
			const next = new Map<string, ResourceEntry>();
			next.set('wf-1', { type: 'workflow', id: 'wf-1', name: 'Workflow wf-1' });
			ctx.thread.producedArtifacts = next;
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
		});

		test('opens an unsaved new-agent artifact on arrival', async () => {
			const ctx = setup();
			const next = new Map<string, ResourceEntry>();
			next.set('aBcDeFgHiJkLmNoP', {
				type: 'agent',
				id: 'aBcDeFgHiJkLmNoP',
				name: 'New agent',
				projectId: 'project-1',
				pending: true,
			});
			ctx.thread.producedArtifacts = next;
			await nextTick();

			expect(ctx.activeTabId.value).toBe('aBcDeFgHiJkLmNoP');
			expect(ctx.isPreviewVisible.value).toBe(true);
			expect(ctx.activeAgentPending.value).toBe(true);
		});

		test('does not clear activeTabId when registry is empty (race condition)', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.selectTab('wf-1');
			await nextTick();

			// Temporarily empty registry (simulates race where registry hasn't been populated yet)
			ctx.thread.producedArtifacts = new Map();
			await nextTick();

			// Tab should remain set — guard skips when tabs are empty
			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(false);
		});
	});
	describe('closing and restoring tabs', () => {
		const buildMessage = (workflowId: string, toolCallId: string) =>
			makeMessage({
				agentTree: makeAgentNode({
					toolCalls: [
						makeToolCall({
							toolCallId,
							toolName: 'workflow_builder_build_workflow',
							result: { success: true, workflowId },
						}),
					],
				}),
			});

		test('selects the next tab when the active tab closes', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			registerWorkflow(ctx.thread, 'wf-3');
			ctx.selectTab('wf-2');

			ctx.closeTab('wf-2');

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['wf-1', 'wf-3']);
			expect(ctx.activeTabId.value).toBe('wf-3');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('keeps the active tab when another tab closes', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			ctx.selectTab('wf-2');

			ctx.closeTab('wf-1');

			expect(ctx.activeTabId.value).toBe('wf-2');
		});

		test('closes the preview when the last tab closes', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.selectTab('wf-1');

			ctx.closeTab('wf-1');

			expect(ctx.openTabs.value).toEqual([]);
			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('opens a closed workflow again when the agent builds it', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			ctx.selectTab('wf-2');
			ctx.closeTab('wf-1');

			ctx.thread.isStreaming = true;
			ctx.thread.messages = [buildMessage('wf-1', 'tc-rebuild')];
			await nextTick();

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['wf-2', 'wf-1']);
			expect(ctx.activeTabId.value).toBe('wf-1');
		});

		test('opens a closed workflow again when the user opens it from the chat', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			ctx.selectTab('wf-2');
			ctx.closeTab('wf-1');

			expect(ctx.openWorkflowPreview('wf-1')).toBe(true);

			expect(ctx.openTabs.value.map((tab) => tab.id)).toContain('wf-1');
			expect(ctx.activeTabId.value).toBe('wf-1');
		});

		test('reorders the tabs and keeps the active tab', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			registerWorkflow(ctx.thread, 'wf-3');
			ctx.selectTab('wf-2');

			ctx.reorderTab('wf-3', 0);

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['wf-3', 'wf-1', 'wf-2']);
			expect(ctx.activeTabId.value).toBe('wf-2');
		});

		test('saves the new order and the active tab after a reorder', async () => {
			vi.useFakeTimers();
			try {
				const save = vi.fn().mockResolvedValue(undefined);
				const ctx = setup({
					tabsStorage: { load: vi.fn().mockResolvedValue(null), save },
				});
				await flushPromises();
				registerWorkflow(ctx.thread, 'wf-1');
				registerWorkflow(ctx.thread, 'wf-2');
				registerWorkflow(ctx.thread, 'wf-3');
				ctx.selectTab('wf-2');
				// Let the save from the selection finish, so only the reorder can save below.
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);
				save.mockClear();

				ctx.reorderTab('wf-3', 0);
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);

				expect(save).toHaveBeenCalledTimes(1);
				expect(save).toHaveBeenCalledWith({
					tabs: [
						{ type: 'workflow', id: 'wf-3', name: 'Workflow wf-3' },
						{ type: 'workflow', id: 'wf-1', name: 'Workflow wf-1' },
						{ type: 'workflow', id: 'wf-2', name: 'Workflow wf-2' },
					],
					closedTabs: [],
					activeTab: { type: 'workflow', id: 'wf-2' },
					previewOpen: true,
				});
			} finally {
				vi.useRealTimers();
			}
		});

		test('stores the default tabs once the messages of a thread without stored tabs load', async () => {
			const save = vi.fn().mockResolvedValue(undefined);
			const ctx = setup({
				threadOverrides: { isHydratingThread: true },
				tabsStorage: { load: vi.fn().mockResolvedValue(null), save },
			});
			await flushPromises();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			await nextTick();

			expect(save).not.toHaveBeenCalled();

			ctx.thread.isHydratingThread = false;
			await nextTick();

			expect(save).toHaveBeenCalledTimes(1);
			expect(save).toHaveBeenCalledWith({
				tabs: [
					{ type: 'workflow', id: 'wf-1', name: 'Workflow wf-1' },
					{ type: 'workflow', id: 'wf-2', name: 'Workflow wf-2' },
				],
				closedTabs: [],
				activeTab: null,
			});
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('shows a resource picked from the project in a new tab', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			ctx.selectTab('wf-1');

			ctx.openTab({
				type: 'agent',
				id: 'agent-9',
				name: 'Picked Agent',
				icon: 'robot',
				projectId: 'project-1',
			});

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['wf-1', 'agent-9']);
			expect(ctx.activeAgentId.value).toBe('agent-9');
			expect(ctx.activeAgentProjectId.value).toBe('project-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('waits for the stored tabs before it picks a tab, then shows the stored active tab', async () => {
			let resolveLoad: (state: Awaited<ReturnType<ThreadTabsStorage['load']>>) => void = () => {};
			const tabsStorage: ThreadTabsStorage = {
				load: async () =>
					await new Promise((resolve) => {
						resolveLoad = resolve;
					}),
				save: vi.fn().mockResolvedValue(undefined),
			};
			const ctx = setup({ tabsStorage });
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			registerWorkflow(ctx.thread, 'wf-3');
			await nextTick();

			expect(ctx.activeTabId.value).toBeUndefined();

			resolveLoad({
				tabs: [
					{ type: 'workflow', id: 'wf-1', name: 'Workflow wf-1' },
					{ type: 'workflow', id: 'wf-2', name: 'Workflow wf-2' },
				],
				closedTabs: [{ type: 'workflow', id: 'wf-3' }],
				activeTab: { type: 'workflow', id: 'wf-2' },
			});
			await flushPromises();

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['wf-1', 'wf-2']);
			expect(ctx.activeTabId.value).toBe('wf-2');
		});

		describe('stored preview state', () => {
			function storageWith(state: Awaited<ReturnType<ThreadTabsStorage['load']>>) {
				return {
					load: vi.fn().mockResolvedValue(state),
					save: vi.fn().mockResolvedValue(undefined),
				} satisfies ThreadTabsStorage;
			}

			const storedTabs = [
				{ type: 'workflow' as const, id: 'wf-1', name: 'Workflow wf-1' },
				{ type: 'workflow' as const, id: 'wf-2', name: 'Workflow wf-2' },
			];

			test('restores the active tab with the preview closed when it was stored as closed', async () => {
				const ctx = setup({
					tabsStorage: storageWith({
						tabs: storedTabs,
						closedTabs: [],
						activeTab: { type: 'workflow', id: 'wf-2' },
						previewOpen: false,
					}),
				});
				registerWorkflow(ctx.thread, 'wf-1');
				registerWorkflow(ctx.thread, 'wf-2');
				await flushPromises();

				expect(ctx.activeTabId.value).toBe('wf-2');
				expect(ctx.isPreviewVisible.value).toBe(false);
			});

			test('opens the preview on the stored tab when it was stored as open', async () => {
				const ctx = setup({
					tabsStorage: storageWith({
						tabs: storedTabs,
						closedTabs: [],
						activeTab: { type: 'workflow', id: 'wf-2' },
						previewOpen: true,
					}),
				});
				registerWorkflow(ctx.thread, 'wf-1');
				registerWorkflow(ctx.thread, 'wf-2');
				await flushPromises();

				expect(ctx.isPreviewVisible.value).toBe(true);
				expect(ctx.activeTabId.value).toBe('wf-2');
			});

			test('does not open the preview for an attached artifact when it was stored as closed', async () => {
				let resolveLoad: (state: Awaited<ReturnType<ThreadTabsStorage['load']>>) => void = () => {};
				const tabsStorage: ThreadTabsStorage = {
					load: async () =>
						await new Promise((resolve) => {
							resolveLoad = resolve;
						}),
					save: vi.fn().mockResolvedValue(undefined),
				};
				const ctx = setup({ tabsStorage });
				registerWorkflow(ctx.thread, 'wf-1');
				ctx.thread.messages = [
					makeMessage({
						role: 'user',
						attachments: [{ type: 'workflow', id: 'wf-1', name: 'Workflow wf-1' }],
					}),
				];
				await nextTick();
				expect(ctx.isPreviewVisible.value).toBe(false);

				resolveLoad({ tabs: storedTabs, closedTabs: [], activeTab: null, previewOpen: false });
				await flushPromises();

				expect(ctx.activeTabId.value).toBe('wf-1');
				expect(ctx.isPreviewVisible.value).toBe(false);
			});

			test('keeps the preview closed when no preview state was stored', async () => {
				const ctx = setup({
					tabsStorage: storageWith({ tabs: storedTabs, closedTabs: [], activeTab: null }),
				});
				registerWorkflow(ctx.thread, 'wf-1');
				registerWorkflow(ctx.thread, 'wf-2');
				await flushPromises();

				expect(ctx.isPreviewVisible.value).toBe(false);
			});

			test('saves the preview as open when the agent opens it over a stored closed preview', async () => {
				vi.useFakeTimers();
				try {
					const tabsStorage = storageWith({
						tabs: storedTabs,
						closedTabs: [],
						activeTab: { type: 'workflow', id: 'wf-1' },
						previewOpen: false,
					});
					const ctx = setup({ tabsStorage });
					registerWorkflow(ctx.thread, 'wf-1');
					registerWorkflow(ctx.thread, 'wf-2');
					await flushPromises();
					expect(ctx.isPreviewVisible.value).toBe(false);

					// The agent changes a workflow whose tab is open, so no tab reopens.
					ctx.thread.isStreaming = true;
					ctx.thread.messages = [buildMessage('wf-2', 'tc-update')];
					await nextTick();
					await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);

					expect(ctx.isPreviewVisible.value).toBe(true);
					expect(tabsStorage.save).toHaveBeenCalledWith(
						expect.objectContaining({ previewOpen: true }),
					);
				} finally {
					vi.useRealTimers();
				}
			});

			test('saves the open preview when the agent opens it in an untouched thread', async () => {
				vi.useFakeTimers();
				try {
					const tabsStorage = storageWith(null);
					const ctx = setup({ tabsStorage });
					registerWorkflow(ctx.thread, 'wf-1');
					await flushPromises();

					ctx.thread.isStreaming = true;
					ctx.thread.messages = [buildMessage('wf-1', 'tc-build')];
					await nextTick();
					await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);

					expect(ctx.isPreviewVisible.value).toBe(true);
					expect(tabsStorage.save).toHaveBeenCalledWith(
						expect.objectContaining({ previewOpen: true }),
					);
				} finally {
					vi.useRealTimers();
				}
			});

			test('saves the closed preview when the user closes it', async () => {
				vi.useFakeTimers();
				try {
					const tabsStorage = storageWith(null);
					const ctx = setup({ tabsStorage });
					await flushPromises();
					registerWorkflow(ctx.thread, 'wf-1');
					ctx.selectTab('wf-1');
					await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);
					tabsStorage.save.mockClear();

					ctx.closePreview();
					await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);

					expect(tabsStorage.save).toHaveBeenCalledWith(
						expect.objectContaining({ previewOpen: false }),
					);
				} finally {
					vi.useRealTimers();
				}
			});
		});

		test('keeps the tab the user picked while the stored tabs loaded', async () => {
			let resolveLoad: (state: Awaited<ReturnType<ThreadTabsStorage['load']>>) => void = () => {};
			const tabsStorage: ThreadTabsStorage = {
				load: async () =>
					await new Promise((resolve) => {
						resolveLoad = resolve;
					}),
				save: vi.fn().mockResolvedValue(undefined),
			};
			const ctx = setup({ tabsStorage });
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			ctx.selectTab('wf-1');

			resolveLoad({
				tabs: [
					{ type: 'workflow', id: 'wf-1', name: 'Workflow wf-1' },
					{ type: 'workflow', id: 'wf-2', name: 'Workflow wf-2' },
				],
				closedTabs: [],
				activeTab: { type: 'workflow', id: 'wf-2' },
			});
			await flushPromises();

			expect(ctx.activeTabId.value).toBe('wf-1');
		});
	});

	describe('tab picked by the user during a run', () => {
		function buildMessage(toolCallId: string, workflowId: string) {
			return makeMessage({
				agentTree: makeAgentNode({
					toolCalls: [
						makeToolCall({
							toolCallId,
							toolName: 'workflow_builder_build_workflow',
							result: { success: true, workflowId },
						}),
					],
				}),
			});
		}

		async function startRunOnWf1() {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			ctx.thread.isStreaming = true;
			ctx.thread.messages = [buildMessage('tc-1', 'wf-1')];
			await nextTick();
			expect(ctx.activeTabId.value).toBe('wf-1');
			return ctx;
		}

		test('stays on the picked tab when the agent builds another workflow', async () => {
			const ctx = await startRunOnWf1();
			ctx.selectTab('wf-2');
			const refreshKey = ctx.workflowRefreshKey.value;

			ctx.thread.messages = [buildMessage('tc-2', 'wf-1')];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-2');
			expect(ctx.isPreviewVisible.value).toBe(true);
			// wf-1 is off screen; it mounts fresh when opened later.
			expect(ctx.workflowRefreshKey.value).toBe(refreshKey);
		});

		test('still refreshes the picked tab when the agent builds that one', async () => {
			const ctx = await startRunOnWf1();
			ctx.selectTab('wf-2');
			const refreshKey = ctx.workflowRefreshKey.value;

			ctx.thread.messages = [buildMessage('tc-2', 'wf-2')];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-2');
			expect(ctx.workflowRefreshKey.value).toBe(refreshKey + 1);
		});

		test('stays on the picked tab when the agent reads another workflow', async () => {
			const ctx = await startRunOnWf1();
			ctx.selectTab('wf-2');

			ctx.thread.messages = [
				makeMessage({
					agentTree: makeAgentNode({
						toolCalls: [
							makeToolCall({
								toolCallId: 'tc-read',
								toolName: 'get_workflow_as_code',
								args: { workflowId: 'wf-1' },
								result: { workflowId: 'wf-1', name: 'Workflow wf-1', code: '' },
							}),
						],
					}),
				}),
			];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-2');
		});

		test('drops the pick when the picked data table is deleted', async () => {
			const ctx = await startRunOnWf1();
			registerDataTable(ctx.thread, 'dt-1', 'Table', 'proj-1');
			ctx.selectTab('dt-1');

			const deleteMessage = makeMessage({
				agentTree: makeAgentNode({
					toolCalls: [
						makeToolCall({
							toolCallId: 'tc-delete',
							toolName: 'data_tables',
							args: { action: 'delete', dataTableId: 'dt-1' },
							result: { success: true },
						}),
					],
				}),
			});
			ctx.thread.messages = [deleteMessage];
			await nextTick();
			expect(ctx.activeTabId.value).toBe('wf-1');

			ctx.thread.messages = [deleteMessage, buildMessage('tc-2', 'wf-2')];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-2');
		});

		test('follows the agent again once the run ends', async () => {
			const ctx = await startRunOnWf1();
			ctx.selectTab('wf-2');

			ctx.thread.isStreaming = false;
			await nextTick();
			ctx.thread.isStreaming = true;
			ctx.thread.messages = [buildMessage('tc-2', 'wf-1')];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
		});

		test('closing the preview drops the pick', async () => {
			const ctx = await startRunOnWf1();
			ctx.selectTab('wf-2');
			ctx.closePreview();

			ctx.thread.messages = [buildMessage('tc-2', 'wf-1')];
			await nextTick();

			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});
	});

	describe('cloud browser tabs', () => {
		function browserTask(
			overrides: Partial<InstanceAiAgentNode> & { taskId: string },
		): InstanceAiAgentNode {
			return makeAgentNode({
				agentId: `agent-${overrides.taskId}`,
				role: 'cloud-browser',
				kind: 'cloud-browser',
				status: 'active',
				title: `Task ${overrides.taskId}`,
				...overrides,
			});
		}

		function setBrowserTasks(thread: MockThread, ...tasks: InstanceAiAgentNode[]) {
			thread.messages = [makeMessage({ agentTree: makeAgentNode({ children: tasks }) })];
		}

		test('opens, selects and shows the tab of a running task', () => {
			const ctx = setup();
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));

			ctx.openCloudBrowserTab('task-1');

			expect(ctx.browserTabs.value).toEqual([
				{
					id: 'browser:task-1',
					type: 'browser',
					name: 'Task task-1',
					icon: 'globe',
					taskId: 'task-1',
					userAction: undefined,
				},
			]);
			expect(ctx.activeTabId.value).toBe('browser:task-1');
			expect(ctx.activeBrowserTab.value?.taskId).toBe('task-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('adds the browser tab after the artifact tabs', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));

			ctx.openCloudBrowserTab('task-1');

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['wf-1', 'browser:task-1']);
		});

		test.each([
			['a done task', 'task-1', { status: 'completed' as const }],
			['a failed task', 'task-1', { status: 'error' as const }],
			['an unknown task', 'task-2', {}],
		])('does not open a tab for %s', (_, taskId, overrides) => {
			const ctx = setup();
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1', ...overrides }));

			ctx.openCloudBrowserTab(taskId);

			expect(ctx.browserTabs.value.map((tab) => tab.taskId)).not.toContain(taskId);
			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('shows a tab for each running task before the user opens it', () => {
			const ctx = setup();
			setBrowserTasks(
				ctx.thread,
				browserTask({ taskId: 'task-1' }),
				browserTask({ taskId: 'task-2' }),
				browserTask({ taskId: 'task-3', status: 'completed' }),
			);

			expect(ctx.browserTabs.value.map((tab) => tab.id)).toEqual([
				'browser:task-1',
				'browser:task-2',
			]);
			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('mounts the live view only of a browser tab the user has looked at', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			setBrowserTasks(
				ctx.thread,
				browserTask({ taskId: 'task-1' }),
				browserTask({ taskId: 'task-2' }),
			);
			expect(ctx.viewedBrowserTabs.value).toEqual([]);

			ctx.openCloudBrowserTab('task-2');
			await nextTick();
			ctx.selectTab('wf-1');
			await nextTick();

			expect(ctx.viewedBrowserTabs.value.map((tab) => tab.id)).toEqual(['browser:task-2']);

			ctx.closeTab('browser:task-2');

			expect(ctx.viewedBrowserTabs.value).toEqual([]);
		});

		test('names the tab "Browser" when the task has no title', () => {
			const ctx = setup();
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1', title: undefined }));

			ctx.openCloudBrowserTab('task-1');

			expect(ctx.browserTabs.value[0].name).toBe('Browser');
		});

		test('passes the user action of the task to its tab', () => {
			const ctx = setup();
			setBrowserTasks(
				ctx.thread,
				browserTask({
					taskId: 'task-1',
					toolCalls: [
						makeToolCall({
							toolName: 'browser_request_user_action',
							args: { reason: 'Log in, please' },
							isLoading: true,
						}),
					],
				}),
			);

			ctx.openCloudBrowserTab('task-1');

			expect(ctx.browserTabs.value[0].userAction).toEqual({
				reason: 'Log in, please',
				userHasControl: true,
			});
		});

		test('does not save browser tabs', async () => {
			vi.useFakeTimers();
			try {
				const save = vi.fn().mockResolvedValue(undefined);
				const ctx = setup({ tabsStorage: { load: vi.fn().mockResolvedValue(null), save } });
				await flushPromises();
				registerWorkflow(ctx.thread, 'wf-1');
				ctx.selectTab('wf-1');
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);
				save.mockClear();
				setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));

				ctx.openCloudBrowserTab('task-1');
				ctx.reorderTab('browser:task-1', 0);
				ctx.closeTab('browser:task-1');
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);

				expect(save).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});

		test('closing the active browser tab hides it and selects another tab', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));
			ctx.openCloudBrowserTab('task-1');

			ctx.closeTab('browser:task-1');

			expect(ctx.browserTabs.value).toEqual([]);
			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
			expect(ctx.cloudBrowserTasks.value.map((task) => task.taskId)).toEqual(['task-1']);
		});

		test('opens a closed browser tab again', () => {
			const ctx = setup();
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));
			ctx.openCloudBrowserTab('task-1');
			ctx.closeTab('browser:task-1');

			ctx.openCloudBrowserTab('task-1');

			expect(ctx.browserTabs.value.map((tab) => tab.id)).toEqual(['browser:task-1']);
			expect(ctx.activeTabId.value).toBe('browser:task-1');
		});

		test('closes the preview when the last tab is a browser tab and it closes', () => {
			const ctx = setup();
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));
			ctx.openCloudBrowserTab('task-1');

			ctx.closeTab('browser:task-1');

			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('removes the tab when its task ends and selects another tab', async () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));
			ctx.openCloudBrowserTab('task-1');

			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1', status: 'completed' }));
			await nextTick();

			expect(ctx.browserTabs.value).toEqual([]);
			expect(ctx.activeTabId.value).toBe('wf-1');
			expect(ctx.isPreviewVisible.value).toBe(true);
		});

		test('closes the preview when the task of the only tab ends', async () => {
			const ctx = setup();
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));
			ctx.openCloudBrowserTab('task-1');

			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1', status: 'completed' }));
			await nextTick();

			expect(ctx.activeTabId.value).toBeUndefined();
			expect(ctx.isPreviewVisible.value).toBe(false);
		});

		test('moves a browser tab between artifact tabs', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			registerWorkflow(ctx.thread, 'wf-2');
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));

			ctx.reorderTab('browser:task-1', 1);

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['wf-1', 'browser:task-1', 'wf-2']);
		});

		test('keeps a moved browser tab in place when another browser tab joins', () => {
			const ctx = setup();
			registerWorkflow(ctx.thread, 'wf-1');
			setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));
			ctx.reorderTab('browser:task-1', 0);

			setBrowserTasks(
				ctx.thread,
				browserTask({ taskId: 'task-1' }),
				browserTask({ taskId: 'task-2' }),
			);

			expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual([
				'browser:task-1',
				'wf-1',
				'browser:task-2',
			]);
		});

		test('moves an artifact tab past a browser tab, and stores the order of the artifact tabs', async () => {
			vi.useFakeTimers();
			try {
				const save = vi.fn().mockResolvedValue(undefined);
				const ctx = setup({ tabsStorage: { load: vi.fn().mockResolvedValue(null), save } });
				await flushPromises();
				registerWorkflow(ctx.thread, 'wf-1');
				registerWorkflow(ctx.thread, 'wf-2');
				setBrowserTasks(ctx.thread, browserTask({ taskId: 'task-1' }));

				ctx.reorderTab('wf-1', 2);
				await vi.advanceTimersByTimeAsync(DEBOUNCE_TIME.API.AUTOSAVE);

				expect(ctx.openTabs.value.map((tab) => tab.id)).toEqual(['wf-2', 'browser:task-1', 'wf-1']);
				const [state] = save.mock.lastCall ?? [];
				expect(state.tabs.map((tab: { id: string }) => tab.id)).toEqual(['wf-2', 'wf-1']);
			} finally {
				vi.useRealTimers();
			}
		});
	});
});
