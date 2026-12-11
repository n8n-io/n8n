import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	documentStore: {
		value: {
			documentId: 'temporary-workflow-id',
			workflowId: 'temporary-workflow-id',
			name: 'My Workflow',
			homeProject: { id: 'team-project-id' } as { id: string } | undefined,
			sharedWithProjects: [] as Array<{ id: string }>,
			getSnapshot: vi.fn(() => ({ id: 'temporary-workflow-id', name: 'My Workflow' })),
		},
	},
	personalProject: { id: 'personal-project-id' } as { id: string } | undefined,
	myProjects: [] as Array<{ id: string }>,
	getWorkflowById: vi.fn(),
	handoffContext: { source: 'credential-modal' },
	routerPush: vi.fn(),
	startThread: vi.fn(),
	openWorkflowThread: vi.fn(),
	telemetryTrack: vi.fn(),
	unsetActiveNodeName: vi.fn(),
	setActiveNodeName: vi.fn(),
	nodeVersionChanges: {} as Record<string, unknown>,
	activeNode: null as { name: string } | null,
	activeExecutionId: undefined as string | undefined,
	displayedExecutionId: undefined as string | undefined,
	getExecutionSnapshot: vi.fn(() => null as { status: string; workflowId: string } | null),
	saveCurrentWorkflow: vi.fn(),
	stateIsDirty: false,
}));

vi.mock('vue-router', () => ({
	useRoute: () => ({ params: {}, query: {} }),
	useRouter: () => ({ push: mocks.routerPush }),
}));

vi.mock('@/app/stores/workflowDocument.store', () => ({
	injectWorkflowDocumentStore: () => mocks.documentStore,
}));

vi.mock('@/app/stores/workflowsList.store', () => ({
	useWorkflowsListStore: () => ({ getWorkflowById: mocks.getWorkflowById }),
}));

vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: () => ({
		get personalProject() {
			return mocks.personalProject;
		},
		get myProjects() {
			return mocks.myProjects;
		},
	}),
}));

vi.mock('@/app/composables/useWorkflowSaving', () => ({
	useWorkflowSaving: () => ({ saveCurrentWorkflow: mocks.saveCurrentWorkflow }),
}));

vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({
		get stateIsDirty() {
			return mocks.stateIsDirty;
		},
	}),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mocks.telemetryTrack }),
}));

vi.mock('../useInstanceAiHandoff', async (importOriginal) => ({
	...(await importOriginal<typeof import('../useInstanceAiHandoff')>()),
	buildInstanceAiCredentialHandoffContext: vi.fn(() => mocks.handoffContext),
	buildInstanceAiCredentialQuestion: vi.fn(() => 'credential question'),
	useInstanceAiHandoff: () => ({
		startThread: mocks.startThread,
		openWorkflowThread: mocks.openWorkflowThread,
	}),
}));

vi.mock('../../instanceAi.store', () => ({
	useInstanceAiStore: () => ({
		getOrCreateRuntime: vi.fn(() => ({ setPendingHandoff: vi.fn() })),
	}),
}));

vi.mock('@/features/ndv/shared/ndv.store', () => ({
	useNDVStore: () => ({
		get activeNode() {
			return mocks.activeNode;
		},
		unsetActiveNodeName: mocks.unsetActiveNodeName,
		setActiveNodeName: mocks.setActiveNodeName,
		get nodeVersionChanges() {
			return mocks.nodeVersionChanges;
		},
		set nodeVersionChanges(value: Record<string, unknown>) {
			mocks.nodeVersionChanges = value;
		},
	}),
}));

vi.mock('@/app/stores/executionData.store', () => ({
	createExecutionDataId: (id: string) => id,
	useExecutionDataStore: () => ({
		getExecutionSnapshot: mocks.getExecutionSnapshot,
	}),
}));

vi.mock('@/app/stores/workflowExecutionState.store', () => ({
	useWorkflowExecutionStateStore: () => ({
		get activeExecutionId() {
			return mocks.activeExecutionId;
		},
		get displayedExecutionId() {
			return mocks.displayedExecutionId;
		},
	}),
}));

import {
	INSTANCE_AI_PROJECT_ID_QUERY,
	INSTANCE_AI_SOURCE_QUERY,
	INSTANCE_AI_VIEW,
} from '../../constants';
import { useInstanceAiHandoffCapability } from '../useInstanceAiHandoffCapability';

async function openWorkflowFromCanvas() {
	await useInstanceAiHandoffCapability().openWorkflow?.('canvas_choice_prompt');
}

const opener = {
	message: 'I updated the "HTTP Request" node from version 1 to version 2.',
	prefillType: 'handoff_node_version_change' as const,
};

async function openWorkflowFromBanner() {
	await useInstanceAiHandoffCapability().openWorkflow?.('node_version_banner', opener);
}

async function openCredentialHelp() {
	return await useInstanceAiHandoffCapability().openCredential?.(
		{ credentialType: 'gmailOAuth2', displayName: 'Gmail OAuth2 API' },
		'credential_edit',
	);
}

function expectCredentialThread(projectId: string) {
	expect(mocks.startThread).toHaveBeenCalledWith(
		projectId,
		'credential question',
		{ kind: 'prefill', prefillType: 'handoff_credential_setup' },
		{ source: 'credential_edit', origin: 'internal' },
		undefined,
		undefined,
		{ newTab: true, context: mocks.handoffContext },
	);
}

describe('useInstanceAiHandoffCapability', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// No entry in the list store → the editor's workflow reads as unsaved.
		mocks.getWorkflowById.mockReset();
		mocks.documentStore.value.homeProject = { id: 'team-project-id' };
		mocks.documentStore.value.sharedWithProjects = [];
		mocks.documentStore.value.workflowId = 'temporary-workflow-id';
		mocks.documentStore.value.name = 'My Workflow';
		mocks.personalProject = { id: 'personal-project-id' };
		mocks.myProjects = [];
		mocks.activeNode = null;
		mocks.nodeVersionChanges = {};
		// Like the real store, closing the node also clears its version changes.
		mocks.unsetActiveNodeName.mockImplementation(() => {
			mocks.activeNode = null;
			mocks.nodeVersionChanges = {};
		});
		mocks.activeExecutionId = undefined;
		mocks.displayedExecutionId = undefined;
		mocks.getExecutionSnapshot.mockReturnValue(null);
		mocks.saveCurrentWorkflow.mockReset().mockResolvedValue(true);
		mocks.stateIsDirty = false;
	});

	describe('openWorkflow', () => {
		it('carries the editor project into the empty view for an unsaved workflow', async () => {
			await openWorkflowFromCanvas();

			expect(mocks.routerPush).toHaveBeenCalledWith({
				name: INSTANCE_AI_VIEW,
				query: {
					[INSTANCE_AI_PROJECT_ID_QUERY]: 'team-project-id',
					[INSTANCE_AI_SOURCE_QUERY]: 'canvas_choice_prompt',
				},
			});
		});

		it('falls back to the personal project when the workflow has no home project', async () => {
			mocks.documentStore.value.homeProject = undefined;

			await openWorkflowFromCanvas();

			expect(mocks.routerPush).toHaveBeenCalledWith({
				name: INSTANCE_AI_VIEW,
				query: {
					[INSTANCE_AI_PROJECT_ID_QUERY]: 'personal-project-id',
					[INSTANCE_AI_SOURCE_QUERY]: 'canvas_choice_prompt',
				},
			});
		});

		it('omits the project query when no project can be resolved', async () => {
			mocks.documentStore.value.homeProject = undefined;
			mocks.personalProject = undefined;

			await openWorkflowFromCanvas();

			expect(mocks.routerPush).toHaveBeenCalledWith({
				name: INSTANCE_AI_VIEW,
				query: { [INSTANCE_AI_SOURCE_QUERY]: 'canvas_choice_prompt' },
			});
		});

		it('opens a workflow shared with the user in the project of the user', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
			mocks.documentStore.value.homeProject = { id: 'owner-personal-project-id' };
			mocks.documentStore.value.sharedWithProjects = [{ id: 'personal-project-id' }];
			mocks.myProjects = [{ id: 'personal-project-id' }];

			await openWorkflowFromCanvas();

			expect(mocks.openWorkflowThread).toHaveBeenCalledWith(
				'personal-project-id',
				{ type: 'workflow', id: 'temporary-workflow-id', name: 'My Workflow' },
				{
					source: 'canvas_choice_prompt',
					origin: 'internal',
					sourceContext: { workflowId: 'temporary-workflow-id' },
				},
				expect.any(Function),
			);
		});

		it('opens a persisted workflow without an opening LLM turn', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });

			await openWorkflowFromCanvas();

			expect(mocks.openWorkflowThread).toHaveBeenCalledWith(
				'team-project-id',
				{
					type: 'workflow',
					id: 'temporary-workflow-id',
					name: 'My Workflow',
				},
				{
					source: 'canvas_choice_prompt',
					origin: 'internal',
					sourceContext: { workflowId: 'temporary-workflow-id' },
				},
				expect.any(Function),
			);
			expect(mocks.startThread).not.toHaveBeenCalled();
			expect(mocks.telemetryTrack).toHaveBeenCalledWith('Instance AI opened from editor', {
				source: 'canvas_choice_prompt',
				workflow_id: 'temporary-workflow-id',
				execution_id: null,
			});
		});

		it('sends an opening turn when the shown execution failed', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
			mocks.activeExecutionId = 'exec-1';
			mocks.getExecutionSnapshot.mockReturnValue({
				status: 'error',
				workflowId: 'temporary-workflow-id',
			});

			await openWorkflowFromCanvas();

			expect(mocks.startThread).toHaveBeenCalledWith(
				'team-project-id',
				'The execution failed. Look into what went wrong and help me fix it.',
				{ kind: 'prefill', prefillType: 'handoff_execution_error' },
				{
					source: 'canvas_choice_prompt',
					origin: 'internal',
					sourceContext: { workflowId: 'temporary-workflow-id', executionId: 'exec-1' },
				},
				[
					{
						type: 'workflow',
						id: 'temporary-workflow-id',
						name: 'My Workflow',
						executionId: 'exec-1',
					},
				],
				expect.any(Function),
				{ newTab: false },
			);
			expect(mocks.openWorkflowThread).not.toHaveBeenCalled();
		});

		it('sends the opener without the execution on the canvas', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
			mocks.activeExecutionId = 'exec-1';
			mocks.getExecutionSnapshot.mockReturnValue({
				status: 'error',
				workflowId: 'temporary-workflow-id',
			});

			await openWorkflowFromBanner();

			expect(mocks.saveCurrentWorkflow).not.toHaveBeenCalled();
			expect(mocks.startThread).toHaveBeenCalledWith(
				'team-project-id',
				opener.message,
				{ kind: 'prefill', prefillType: 'handoff_node_version_change' },
				{
					source: 'node_version_banner',
					origin: 'internal',
					sourceContext: { workflowId: 'temporary-workflow-id' },
				},
				[
					{
						type: 'workflow',
						id: 'temporary-workflow-id',
						name: 'My Workflow',
					},
				],
				expect.any(Function),
				{ newTab: false },
			);
		});

		it('saves a dirty workflow before it sends the opener', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
			mocks.stateIsDirty = true;

			await openWorkflowFromBanner();

			expect(mocks.saveCurrentWorkflow).toHaveBeenCalledWith({}, false);
			expect(mocks.startThread).toHaveBeenCalledTimes(1);
			expect(mocks.saveCurrentWorkflow.mock.invocationCallOrder[0]).toBeLessThan(
				mocks.startThread.mock.invocationCallOrder[0],
			);
		});

		it('does not hand off when the save fails', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
			mocks.stateIsDirty = true;
			mocks.activeNode = { name: 'HTTP Request' };
			mocks.saveCurrentWorkflow.mockResolvedValue(false);

			await openWorkflowFromBanner();

			expect(mocks.unsetActiveNodeName).not.toHaveBeenCalled();
			expect(mocks.startThread).not.toHaveBeenCalled();
			expect(mocks.openWorkflowThread).not.toHaveBeenCalled();
			expect(mocks.routerPush).not.toHaveBeenCalled();
		});

		it('opens the node again when the thread does not start', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
			mocks.activeNode = { name: 'HTTP Request' };
			const changes = { 'node-id': { fromVersion: 1 } };
			mocks.nodeVersionChanges = changes;
			mocks.startThread.mockResolvedValueOnce('failed');

			await openWorkflowFromBanner();

			expect(mocks.setActiveNodeName).toHaveBeenCalledWith('HTTP Request', 'other');
			expect(mocks.nodeVersionChanges).toBe(changes);
		});

		it('leaves the node the user opened meanwhile when the thread does not start', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
			mocks.activeNode = { name: 'HTTP Request' };
			mocks.startThread.mockImplementationOnce(async () => {
				mocks.activeNode = { name: 'Other node' };
				return 'failed';
			});

			await openWorkflowFromBanner();

			expect(mocks.setActiveNodeName).not.toHaveBeenCalled();
		});

		it('leaves the node closed after the thread starts', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
			mocks.activeNode = { name: 'HTTP Request' };
			mocks.startThread.mockResolvedValueOnce('started');

			await openWorkflowFromBanner();

			expect(mocks.setActiveNodeName).not.toHaveBeenCalled();
		});

		it('does not save a dirty workflow when there is no opener', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
			mocks.stateIsDirty = true;

			await openWorkflowFromCanvas();

			expect(mocks.saveCurrentWorkflow).not.toHaveBeenCalled();
			expect(mocks.openWorkflowThread).toHaveBeenCalledTimes(1);
		});

		it('saves a new workflow and then sends the opener', async () => {
			mocks.saveCurrentWorkflow.mockImplementation(async () => {
				mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });
				return true;
			});

			await openWorkflowFromBanner();

			expect(mocks.saveCurrentWorkflow).toHaveBeenCalledWith({}, false);
			expect(mocks.startThread).toHaveBeenCalledWith(
				'team-project-id',
				opener.message,
				{ kind: 'prefill', prefillType: 'handoff_node_version_change' },
				expect.objectContaining({ source: 'node_version_banner' }),
				[{ type: 'workflow', id: 'temporary-workflow-id', name: 'My Workflow' }],
				expect.any(Function),
				{ newTab: false },
			);
			expect(mocks.routerPush).not.toHaveBeenCalled();
		});
	});

	describe('openCredential', () => {
		it('starts the thread in the editor project for an unsaved workflow', async () => {
			await openCredentialHelp();

			expectCredentialThread('team-project-id');
		});

		it('starts the thread in the editor project for a saved workflow', async () => {
			mocks.getWorkflowById.mockReturnValue({ id: 'temporary-workflow-id' });

			await openCredentialHelp();

			expectCredentialThread('team-project-id');
		});

		it('falls back to the personal project when the workflow has no home project', async () => {
			mocks.documentStore.value.homeProject = undefined;

			await openCredentialHelp();

			expectCredentialThread('personal-project-id');
		});

		it('navigates to the empty view when no project can be resolved', async () => {
			mocks.documentStore.value.homeProject = undefined;
			mocks.personalProject = undefined;

			const keepModalOpen = await openCredentialHelp();

			expect(mocks.startThread).not.toHaveBeenCalled();
			expect(mocks.routerPush).toHaveBeenCalledWith({
				name: INSTANCE_AI_VIEW,
				query: { [INSTANCE_AI_SOURCE_QUERY]: 'credential_edit' },
			});
			expect(keepModalOpen).toBe(false);
		});
	});
});
