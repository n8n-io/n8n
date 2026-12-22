import { NO_NETWORK_ERROR_CODE, ResponseError } from '@n8n/rest-api-client';
import { INSTANCE_AI_PREFILL_TYPE_FALLBACK } from '../prefills';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	instanceAiReady: { value: true },
	settings: { isAssistantAgentEnabled: false },
	telemetryTrack: vi.fn(),
	routerPush: vi.fn(),
	syncThread: vi.fn(),
	updateThreadMetadata: vi.fn(),
	deleteThread: vi.fn(),
	getOrCreateRuntime: vi.fn(),
	sendMessage: vi.fn(),
	showError: vi.fn(),
	captureException: vi.fn(),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({
		push: mocks.routerPush,
		resolve: vi.fn(),
	}),
}));
vi.mock('uuid', () => ({ v4: () => 'thread-1' }));
vi.mock('@sentry/vue', () => ({ captureException: mocks.captureException }));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: {}, pushRef: 'push-ref', instanceId: 'instance-1' }),
}));
vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: mocks.telemetryTrack }),
}));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mocks.showError }),
}));
vi.mock('../composables/useInstanceAiAvailability', () => ({
	useInstanceAiReady: () => mocks.instanceAiReady,
}));
vi.mock('../instanceAi.store', () => ({
	useInstanceAiStore: () => ({
		syncThread: mocks.syncThread,
		updateThreadMetadata: mocks.updateThreadMetadata,
		deleteThread: mocks.deleteThread,
		getOrCreateRuntime: mocks.getOrCreateRuntime,
	}),
}));
vi.mock('../instanceAiSettings.store', () => ({
	useInstanceAiSettingsStore: () => mocks.settings,
}));
vi.mock('@/features/collaboration/projects/projects.store', () => ({
	useProjectsStore: () => ({
		personalProject: { id: 'personal-1' },
		getPersonalProject: vi.fn(),
	}),
}));

import {
	forgetAssistantAgentThread,
	getAssistantAgentLaunch,
	knownAssistantThreadRuntime,
} from '../assistantAgent/assistantAgentThreads';
import {
	buildInstanceAiAgentPreviewHandoffContext,
	buildInstanceAiCredentialHandoffContext,
	claimPendingFirstMessage,
	clearPendingAgentAttachment,
	clearPendingComposerDraft,
	clearPendingFirstMessage,
	clearPendingHandoffContext,
	clearPendingThreadHandoff,
	clearPendingWorkflowAttachment,
	consumePendingFirstMessage,
	consumePendingRedirectLanding,
	getPendingAgentAttachment,
	getPendingComposerDraft,
	getPendingHandoffContext,
	getPendingWorkflowAttachment,
	provisionContextOnlyThread,
	provisionLaunchedThread,
	provisionLaunchedSubjectThread,
	provisionSubjectThread,
	provisionWorkflowThread,
	readPendingFirstMessage,
	stashPendingAgentAttachment,
	stashPendingComposerDraft,
	stashPendingFirstMessage,
	stashPendingHandoffContext,
	stashPendingRedirectLanding,
	stashPendingWorkflowAttachment,
	useInstanceAiHandoff,
} from '../composables/useInstanceAiHandoff';
import type { PendingFirstMessage } from '../composables/useInstanceAiHandoff';

describe('useInstanceAiHandoff', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		localStorage.clear();
		forgetAssistantAgentThread('thread-1');
		mocks.instanceAiReady.value = true;
		mocks.settings.isAssistantAgentEnabled = false;
		mocks.syncThread.mockResolvedValue(undefined);
		mocks.updateThreadMetadata.mockResolvedValue(undefined);
		mocks.deleteThread.mockResolvedValue(true);
		mocks.getOrCreateRuntime.mockReturnValue({ sendMessage: mocks.sendMessage });
	});

	it('builds credential modal handoff context without empty optional fields', () => {
		expect(
			buildInstanceAiCredentialHandoffContext({
				credentialType: 'gmailOAuth2',
				displayName: 'Gmail OAuth2 API',
				nodeName: 'Gmail',
				nodeType: 'n8n-nodes-base.gmail',
				documentationUrl:
					'https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/',
				oauthRedirectUrl: 'http://localhost:5678/rest/oauth2-credential/callback',
			}),
		).toEqual({
			source: 'credential-modal',
			credential: {
				credentialType: 'gmailOAuth2',
				displayName: 'Gmail OAuth2 API',
				nodeName: 'Gmail',
				nodeType: 'n8n-nodes-base.gmail',
				documentationUrl:
					'https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/',
				oauthRedirectUrl: 'http://localhost:5678/rest/oauth2-credential/callback',
			},
		});
	});

	it('builds agent preview handoff context for a full preview session', () => {
		expect(
			buildInstanceAiAgentPreviewHandoffContext({
				agentId: 'agent-1',
				threadId: 'thread-1',
			}),
		).toEqual({
			source: 'agent-preview',
			agentId: 'agent-1',
			threadId: 'thread-1',
		});
	});

	it('forwards executionId when provided', () => {
		expect(
			buildInstanceAiAgentPreviewHandoffContext({
				agentId: 'agent-1',
				threadId: 'thread-1',
				executionId: 'exec-1',
			}),
		).toEqual({
			source: 'agent-preview',
			agentId: 'agent-1',
			threadId: 'thread-1',
			executionId: 'exec-1',
		});
	});

	it('forwards agentName, agentIcon and sessionTitle when provided', () => {
		expect(
			buildInstanceAiAgentPreviewHandoffContext({
				agentId: 'agent-1',
				threadId: 'thread-1',
				agentName: 'SEO Auditor',
				agentIcon: 'search',
				sessionTitle: 'Help with tone',
			}),
		).toEqual({
			source: 'agent-preview',
			agentId: 'agent-1',
			threadId: 'thread-1',
			agentName: 'SEO Auditor',
			agentIcon: 'search',
			sessionTitle: 'Help with tone',
		});
	});

	it('keeps a pending handoff context until it is explicitly cleared', () => {
		const context = buildInstanceAiAgentPreviewHandoffContext({
			agentId: 'agent-1',
			threadId: 'thread-1',
		});

		stashPendingHandoffContext('thread-1', context);

		expect(getPendingHandoffContext('thread-1')).toEqual(context);
		expect(getPendingHandoffContext('thread-1')).toEqual(context);
		clearPendingHandoffContext('thread-1');
		expect(getPendingHandoffContext('thread-1')).toBeNull();
	});

	// A raw string is what a previous deploy stashed. Both surfaces that stash a
	// draft are hand-offs, so naming either one would mis-attribute the other --
	// report the read-path fallback instead of guessing.
	it('replays a composer draft stashed by a previous deploy under the fallback type', () => {
		localStorage.setItem('n8n-instance-ai-composer-draft:thread-1', 'Fix the failed tool calls');

		expect(getPendingComposerDraft('thread-1')).toEqual({
			text: 'Fix the failed tool calls',
			prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK,
		});
	});

	it('keeps a pending composer draft until it is explicitly cleared', () => {
		stashPendingComposerDraft('thread-1', {
			text: 'Fix this tool failure',
			prefillType: 'handoff_credential_setup',
		});

		expect(getPendingComposerDraft('thread-1')).toEqual({
			text: 'Fix this tool failure',
			prefillType: 'handoff_credential_setup',
		});
		expect(getPendingComposerDraft('thread-1')).toEqual({
			text: 'Fix this tool failure',
			prefillType: 'handoff_credential_setup',
		});
		clearPendingComposerDraft('thread-1');
		expect(getPendingComposerDraft('thread-1')).toBeNull();
	});

	it('provisions a context-only thread with an optional composer draft', async () => {
		const context = buildInstanceAiAgentPreviewHandoffContext({
			agentId: 'agent-1',
			threadId: 'preview-thread-1',
			executionId: 'exec-1',
		});
		const launch = {
			source: 'agent_preview' as const,
			origin: 'internal' as const,
		};

		const threadId = await provisionContextOnlyThread('project-1', context, launch, {
			text: 'Fix this tool failure',
			prefillType: 'handoff_credential_setup',
		});

		expect(threadId).toBe('thread-1');
		expect(mocks.syncThread).toHaveBeenCalledWith('thread-1', 'project-1', launch);
		expect(getPendingHandoffContext('thread-1')).toEqual(context);
		expect(getPendingComposerDraft('thread-1')).toEqual({
			text: 'Fix this tool failure',
			prefillType: 'handoff_credential_setup',
		});
	});

	it('keeps a pending agent attachment until it is explicitly cleared', () => {
		const attachment = {
			type: 'agent' as const,
			id: 'agent-1',
			name: 'New agent',
			projectId: 'project-1',
		};

		stashPendingAgentAttachment('thread-1', attachment);

		expect(getPendingAgentAttachment('thread-1')).toEqual(attachment);
		expect(getPendingAgentAttachment('thread-1')).toEqual(attachment);
		clearPendingAgentAttachment('thread-1');
		expect(getPendingAgentAttachment('thread-1')).toBeNull();
	});

	it('clears all pending handoff state for a thread', () => {
		const context = buildInstanceAiAgentPreviewHandoffContext({
			agentId: 'agent-1',
			threadId: 'preview-thread-1',
		});
		stashPendingHandoffContext('thread-1', context);
		stashPendingComposerDraft('thread-1', {
			text: 'Fix the failed tool calls',
			prefillType: 'handoff_agent_change_request',
		});
		stashPendingAgentAttachment('thread-1', {
			type: 'agent',
			id: 'agent-1',
			projectId: 'project-1',
		});
		stashPendingWorkflowAttachment('thread-1', {
			type: 'workflow',
			id: 'wf-1',
			name: 'My Workflow',
		});

		stashPendingFirstMessage('thread-1', {
			message: 'Set up the credential',
			authorship: { kind: 'prefill', prefillType: 'handoff_credential_setup' },
		});
		stashPendingRedirectLanding('thread-1');

		clearPendingThreadHandoff('thread-1');

		expect(getPendingHandoffContext('thread-1')).toBeNull();
		expect(getPendingComposerDraft('thread-1')).toBeNull();
		expect(getPendingAgentAttachment('thread-1')).toBeNull();
		expect(getPendingWorkflowAttachment('thread-1')).toBeNull();
		// A thread that disappears before its opening message is replayed must not leave the
		// payload behind: nothing would ever consume it again.
		expect(consumePendingFirstMessage('thread-1')).toBeNull();
		expect(consumePendingRedirectLanding('thread-1')).toBe(false);
	});

	it('round-trips a pending workflow attachment', () => {
		stashPendingWorkflowAttachment('thread-1', {
			type: 'workflow',
			id: 'wf-1',
			name: 'My Workflow',
			executionId: 'exec-1',
		});

		expect(getPendingWorkflowAttachment('thread-1')).toEqual({
			type: 'workflow',
			id: 'wf-1',
			name: 'My Workflow',
			executionId: 'exec-1',
		});

		clearPendingWorkflowAttachment('thread-1');
		expect(getPendingWorkflowAttachment('thread-1')).toBeNull();
	});

	it('provisions a workflow thread without stashing an opening message', async () => {
		const threadId = await provisionWorkflowThread(
			'project-1',
			{ type: 'workflow', id: 'wf-1', name: 'My Workflow' },
			{ source: 'canvas_action_button', origin: 'internal' },
		);

		expect(threadId).toBe('thread-1');
		expect(mocks.syncThread).toHaveBeenCalledWith('thread-1', 'project-1', {
			source: 'canvas_action_button',
			origin: 'internal',
		});
		expect(getPendingWorkflowAttachment('thread-1')).toEqual({
			type: 'workflow',
			id: 'wf-1',
			name: 'My Workflow',
		});
		expect(consumePendingFirstMessage('thread-1')).toBeNull();
		expect(consumePendingRedirectLanding('thread-1')).toBe(false);
	});

	it('stashes a one-shot landing marker for a workflow-list auto redirect', async () => {
		const threadId = await provisionWorkflowThread(
			'project-1',
			{ type: 'workflow', id: 'wf-1', name: 'My Workflow' },
			{ source: 'workflow_list_auto', origin: 'internal', sourceContext: { workflowId: 'wf-1' } },
		);

		expect(threadId).toBe('thread-1');
		expect(consumePendingRedirectLanding('thread-1')).toBe(true);
		expect(consumePendingRedirectLanding('thread-1')).toBe(false);
	});

	it('opens a workflow thread without sending a message', async () => {
		const { openWorkflowThread } = useInstanceAiHandoff();
		const prepare = vi.fn();

		const opened = await openWorkflowThread(
			'project-1',
			{ type: 'workflow', id: 'wf-1', name: 'My Workflow' },
			{ source: 'canvas_action_button', origin: 'internal' },
			prepare,
		);

		expect(opened).toBe(true);
		expect(prepare).toHaveBeenCalledWith('thread-1');
		expect(mocks.sendMessage).not.toHaveBeenCalled();
		expect(mocks.routerPush).toHaveBeenCalledWith({
			name: 'InstanceAiThread',
			params: { threadId: 'thread-1' },
		});
		expect(getPendingWorkflowAttachment('thread-1')).toEqual({
			type: 'workflow',
			id: 'wf-1',
			name: 'My Workflow',
		});
	});

	it('deletes the workflow thread when the navigation to it is aborted', async () => {
		mocks.routerPush.mockResolvedValueOnce(new Error('Navigation aborted'));
		const { openWorkflowThread } = useInstanceAiHandoff();

		const opened = await openWorkflowThread(
			'project-1',
			{ type: 'workflow', id: 'wf-1', name: 'My Workflow' },
			{ source: 'canvas_action_button', origin: 'internal' },
		);

		expect(opened).toBe(false);
		expect(getPendingWorkflowAttachment('thread-1')).toBeNull();
		expect(mocks.deleteThread).toHaveBeenCalledWith('thread-1', { silent: true });
		expect(mocks.showError).toHaveBeenCalledOnce();
	});

	describe('startThread in the same tab', () => {
		const start = async () =>
			await useInstanceAiHandoff().startThread(
				'project-1',
				'The execution failed.',
				{ kind: 'prefill', prefillType: 'handoff_execution_error' },
				{ source: 'node_error_view', origin: 'internal' },
			);

		it('sends the opening message after the navigation lands', async () => {
			const calls: string[] = [];
			mocks.routerPush.mockImplementationOnce(async () => {
				calls.push('push');
			});
			mocks.sendMessage.mockImplementationOnce(async () => {
				calls.push('send');
				return true;
			});

			await expect(start()).resolves.toBe('started');

			expect(mocks.routerPush).toHaveBeenCalledWith({
				name: 'InstanceAiThread',
				params: { threadId: 'thread-1' },
			});
			expect(calls).toEqual(['push', 'send']);
			expect(mocks.deleteThread).not.toHaveBeenCalled();
		});

		it('deletes the thread and does not send when the navigation is aborted', async () => {
			const failure = new Error('Navigation aborted');
			mocks.routerPush.mockResolvedValueOnce(failure);

			await expect(start()).resolves.toBe('failed');

			expect(mocks.sendMessage).not.toHaveBeenCalled();
			expect(mocks.deleteThread).toHaveBeenCalledWith('thread-1', { silent: true });
			expect(mocks.showError).toHaveBeenCalledOnce();
			expect(mocks.captureException).toHaveBeenCalledWith(failure, expect.anything());
		});

		it.each([
			new TypeError('Failed to fetch dynamically imported module'),
			new ResponseError('Network unavailable', { errorCode: NO_NETWORK_ERROR_CODE }),
		])('cleans up without reporting a navigation error: $message', async (error) => {
			stashPendingComposerDraft('thread-1', {
				text: 'The execution failed.',
				prefillType: 'handoff_execution_error',
			});
			mocks.routerPush.mockRejectedValueOnce(error);

			await expect(start()).resolves.toBe('failed');

			expect(mocks.sendMessage).not.toHaveBeenCalled();
			expect(getPendingComposerDraft('thread-1')).toBeNull();
			expect(mocks.deleteThread).toHaveBeenCalledWith('thread-1', { silent: true });
			expect(mocks.showError).toHaveBeenCalledOnce();
			expect(mocks.captureException).not.toHaveBeenCalled();
		});

		it('reports a 502 navigation error once with the hand-off source', async () => {
			const error = new ResponseError('Bad Gateway', { httpStatusCode: 502 });
			mocks.routerPush.mockRejectedValueOnce(error);

			await expect(start()).resolves.toBe('failed');

			expect(mocks.captureException).toHaveBeenCalledExactlyOnceWith(error, {
				tags: { source: 'instance-ai-handoff' },
			});
		});

		it('reports a failed start when the thread cannot be created', async () => {
			mocks.syncThread.mockRejectedValueOnce(new Error('Offline'));

			await expect(start()).resolves.toBe('failed');

			expect(mocks.routerPush).not.toHaveBeenCalled();
			expect(mocks.sendMessage).not.toHaveBeenCalled();
			expect(mocks.showError).toHaveBeenCalledOnce();
		});

		it('reports a busy start without a thread while another hand-off is in flight', async () => {
			let landNavigation: () => void = () => {};
			mocks.routerPush.mockImplementationOnce(
				async () => await new Promise<void>((resolve) => (landNavigation = resolve)),
			);
			const first = start();
			await vi.waitFor(() => expect(mocks.routerPush).toHaveBeenCalledOnce());

			await expect(start()).resolves.toBe('busy');
			expect(mocks.syncThread).toHaveBeenCalledOnce();

			landNavigation();
			await expect(first).resolves.toBe('started');
			expect(mocks.sendMessage).toHaveBeenCalledOnce();
		});

		it('accepts a new hand-off after a failed navigation', async () => {
			mocks.routerPush.mockRejectedValueOnce(new Error('Navigation failed'));
			await start();

			await start();

			expect(mocks.syncThread).toHaveBeenCalledTimes(2);
			expect(mocks.sendMessage).toHaveBeenCalledOnce();
		});
	});

	it('openThreadForDraft stashes the workflow attachment without an opening message', async () => {
		const { openThreadForDraft } = useInstanceAiHandoff();
		const setPendingHandoff = vi.fn();
		mocks.getOrCreateRuntime.mockReturnValue({
			sendMessage: mocks.sendMessage,
			setPendingHandoff,
		});

		const threadId = await openThreadForDraft({
			id: 'wf-1',
			name: 'My Workflow',
			snapshot: { id: 'wf-1', name: 'My Workflow' } as never,
		});

		expect(threadId).toBe('thread-1');
		expect(getPendingWorkflowAttachment('thread-1')).toEqual({
			type: 'workflow',
			id: 'wf-1',
			name: 'My Workflow',
		});
		expect(consumePendingFirstMessage('thread-1')).toBeNull();
		expect(setPendingHandoff).toHaveBeenCalledWith({
			workflowId: 'wf-1',
			workflow: { id: 'wf-1', name: 'My Workflow' },
			workflowSaved: false,
		});
		expect(mocks.sendMessage).not.toHaveBeenCalled();
	});

	// A stashed opener is always n8n-authored -- every stash comes from a hand-off.
	// Reporting it as user-typed would be the misclassification the type prevents.
	it('replays an opening message stashed by a previous deploy as an untyped pre-fill', () => {
		localStorage.setItem(
			'n8n-instance-ai-first-message:thread-1',
			JSON.stringify({ message: 'Set up the credential' }),
		);

		expect(consumePendingFirstMessage('thread-1')).toEqual({
			message: 'Set up the credential',
			authorship: { kind: 'prefill', prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK },
		});
	});

	// The draft is text the user is about to send, so an unreadable envelope must
	// not discard it.
	it('keeps a composer draft whose stored envelope is unusable', () => {
		localStorage.setItem('n8n-instance-ai-composer-draft:thread-1', JSON.stringify({ nope: 1 }));

		expect(getPendingComposerDraft('thread-1')).toEqual({
			text: JSON.stringify({ nope: 1 }),
			prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK,
		});
	});

	// A retired or mistyped value must not cost the user their draft text, and must
	// certainly not put the raw envelope in the composer for them to send.
	it('keeps the draft text when the stored pre-fill type is not recognised', () => {
		localStorage.setItem(
			'n8n-instance-ai-composer-draft:thread-1',
			JSON.stringify({ text: 'Fix the failed tool calls', prefillType: 'retired_catalog' }),
		);

		expect(getPendingComposerDraft('thread-1')).toEqual({
			text: 'Fix the failed tool calls',
			prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK,
		});
	});

	it('round-trips a composer draft stashed under the fallback type', () => {
		stashPendingComposerDraft('thread-1', {
			text: 'Fix the failed tool calls',
			prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK,
		});

		expect(getPendingComposerDraft('thread-1')).toEqual({
			text: 'Fix the failed tool calls',
			prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK,
		});
	});

	it('drops a stashed opening message without consuming it', () => {
		stashPendingFirstMessage('thread-1', {
			message: 'Set up the credential',
			authorship: { kind: 'prefill', prefillType: 'handoff_credential_setup' },
		});

		clearPendingFirstMessage('thread-1');

		expect(consumePendingFirstMessage('thread-1')).toBeNull();
	});

	it('reads a stashed opening message without removing it, until one reader claims it', () => {
		const payload: PendingFirstMessage = {
			message: 'The execution failed. Look into what went wrong and help me fix it.',
			authorship: { kind: 'prefill', prefillType: 'handoff_execution_error' },
			attachments: [{ type: 'workflow', id: 'wf-1', executionId: 'exec-1' }],
		};
		stashPendingFirstMessage('thread-1', payload);

		expect(readPendingFirstMessage('thread-1')).toEqual(payload);
		expect(readPendingFirstMessage('thread-1')).toEqual(payload);

		expect(claimPendingFirstMessage('thread-1')).toBe(true);
		expect(claimPendingFirstMessage('thread-1')).toBe(false);
		expect(readPendingFirstMessage('thread-1')).toBeNull();
	});

	it('round-trips an opening message with its attachments so a refused send can requeue it', () => {
		const payload: PendingFirstMessage = {
			message: 'Fix this workflow',
			authorship: { kind: 'prefill', prefillType: 'handoff_credential_setup' },
			attachments: [{ type: 'agent', id: 'agent-1', projectId: 'project-1' }],
			context: buildInstanceAiAgentPreviewHandoffContext({
				agentId: 'agent-1',
				threadId: 'preview-thread-1',
			}),
		};
		stashPendingFirstMessage('thread-1', payload);

		// Mirrors the thread view: consume, send, and on refusal put the payload back intact.
		const consumed = consumePendingFirstMessage('thread-1');
		expect(consumed).toEqual(payload);
		expect(consumePendingFirstMessage('thread-1')).toBeNull();

		stashPendingFirstMessage('thread-1', consumed!);

		expect(consumePendingFirstMessage('thread-1')).toEqual(payload);
	});

	it('mints a thread bound to a non-pending agent subject', async () => {
		const threadId = await provisionSubjectThread(
			{ type: 'agent', id: 'agent-1', projectId: 'project-1', name: 'Support agent' },
			{ source: 'agent_builder_page', origin: 'internal' },
		);

		expect(threadId).toBe('thread-1');
		expect(mocks.syncThread).toHaveBeenCalledWith('thread-1', 'project-1', {
			source: 'agent_builder_page',
			origin: 'internal',
		});
		expect(mocks.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
			instanceAiAgentBuilderTarget: {
				agentId: 'agent-1',
				projectId: 'project-1',
				name: 'Support agent',
			},
		});
		expect(getPendingAgentAttachment('thread-1')).toEqual({
			type: 'agent',
			id: 'agent-1',
			projectId: 'project-1',
			name: 'Support agent',
		});
	});

	it('mints a thread with a pending marker for a pending agent subject, merging extra metadata into the same write', async () => {
		const threadId = await provisionSubjectThread(
			{ type: 'agent', id: 'agent-1', projectId: 'project-1', pending: true },
			{ source: 'agent_builder_page', origin: 'internal' },
			{ instanceAiAgentPreviewView: { agentId: 'agent-1', threadId: 'preview-1' } },
		);

		expect(threadId).toBe('thread-1');
		expect(mocks.updateThreadMetadata).toHaveBeenCalledExactlyOnceWith('thread-1', {
			instanceAiPendingAgentTarget: { projectId: 'project-1', agentId: 'agent-1' },
			instanceAiAgentPreviewView: { agentId: 'agent-1', threadId: 'preview-1' },
		});
	});

	it('binds the subject of a launched thread on the current runtime', async () => {
		const threadId = await provisionLaunchedSubjectThread(
			{ type: 'app', id: 'app-1', projectId: 'project-1' },
			{ source: 'app_builder_page', origin: 'internal' },
		);

		expect(threadId).toBe('thread-1');
		expect(mocks.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
			instanceAiAppTargets: [{ appId: 'app-1', projectId: 'project-1' }],
		});
		expect(getAssistantAgentLaunch('thread-1')).toBeUndefined();
	});

	it('mints a thread bound to an existing app', async () => {
		const threadId = await provisionSubjectThread(
			{ type: 'app', id: 'app-1', projectId: 'project-1' },
			{ source: 'app_builder_page', origin: 'internal' },
		);

		expect(threadId).toBe('thread-1');
		expect(mocks.syncThread).toHaveBeenCalledWith('thread-1', 'project-1', {
			source: 'app_builder_page',
			origin: 'internal',
		});
		expect(mocks.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
			instanceAiAppTargets: [{ appId: 'app-1', projectId: 'project-1' }],
		});
	});

	it('mints a thread with a pending target for a new app', async () => {
		await provisionSubjectThread(
			{ type: 'app', id: 'app-1', projectId: 'project-1', pending: true },
			{ source: 'app_builder_page', origin: 'internal' },
		);

		expect(mocks.updateThreadMetadata).toHaveBeenCalledWith('thread-1', {
			instanceAiPendingAppTarget: { appId: 'app-1', projectId: 'project-1' },
		});
	});

	it('deletes the thread and rethrows when the target metadata write fails, without a second toast', async () => {
		mocks.updateThreadMetadata.mockRejectedValueOnce(new Error('Save failed'));

		await expect(
			provisionSubjectThread(
				{ type: 'agent', id: 'agent-1', projectId: 'project-1' },
				{ source: 'agent_builder_page', origin: 'internal' },
			),
		).rejects.toThrow('Save failed');
		expect(mocks.deleteThread).toHaveBeenCalledWith('thread-1', { silent: true });
		expect(mocks.showError).not.toHaveBeenCalled();
	});

	it('preserves a mounted draft runtime when its target metadata write fails', async () => {
		mocks.updateThreadMetadata.mockRejectedValueOnce(new Error('Save failed'));

		await expect(
			provisionSubjectThread(
				{ type: 'agent', id: 'agent-1', projectId: 'project-1' },
				{ source: 'agent_builder_page', origin: 'internal' },
				undefined,
				'draft-thread',
			),
		).rejects.toThrow('Save failed');
		expect(mocks.syncThread).toHaveBeenCalledWith('draft-thread', 'project-1', {
			source: 'agent_builder_page',
			origin: 'internal',
		});
		expect(mocks.deleteThread).toHaveBeenCalledWith('draft-thread', {
			silent: true,
			preserveRuntime: true,
		});
	});

	it('opens a thread with a composer draft without sending it', async () => {
		const { openThreadWithDraft } = useInstanceAiHandoff();

		const opened = await openThreadWithDraft(
			'project-1',
			{ text: 'Suggest my preferences', prefillType: 'preferences_suggestion' },
			{ source: 'preferences_empty_state', origin: 'internal' },
		);

		expect(opened).toBe(true);
		expect(mocks.syncThread).toHaveBeenCalledWith('thread-1', 'project-1', {
			source: 'preferences_empty_state',
			origin: 'internal',
		});
		expect(mocks.sendMessage).not.toHaveBeenCalled();
		expect(mocks.routerPush).toHaveBeenCalledWith({
			name: 'InstanceAiThread',
			params: { threadId: 'thread-1' },
		});
		expect(getPendingComposerDraft('thread-1')).toEqual({
			text: 'Suggest my preferences',
			prefillType: 'preferences_suggestion',
		});
	});

	it('stashes no draft when the draft thread cannot be created', async () => {
		mocks.syncThread.mockRejectedValueOnce(new Error('offline'));
		const { openThreadWithDraft } = useInstanceAiHandoff();

		const opened = await openThreadWithDraft(
			'project-1',
			{ text: 'Suggest my preferences', prefillType: 'preferences_suggestion' },
			{ source: 'preferences_empty_state', origin: 'internal' },
		);

		expect(opened).toBe(false);
		expect(getPendingComposerDraft('thread-1')).toBeNull();
		expect(mocks.routerPush).not.toHaveBeenCalled();
		expect(mocks.showError).toHaveBeenCalledOnce();
	});

	describe('before setup is finished', () => {
		beforeEach(() => {
			mocks.instanceAiReady.value = false;
		});

		it('routes startThread to the assistant instead of sending the opening turn', async () => {
			const { startThread } = useInstanceAiHandoff();

			const outcome = await startThread(
				'project-1',
				'Fix my workflow',
				{ kind: 'prefill', prefillType: 'handoff_execution_error' },
				{ source: 'canvas_action_button', origin: 'internal' },
			);

			expect(outcome).toBe('setup');
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(mocks.sendMessage).not.toHaveBeenCalled();
			expect(mocks.routerPush).toHaveBeenCalledWith({ name: 'InstanceAi' });
		});

		it('routes openThreadWithContext to the assistant without minting a thread', async () => {
			const { openThreadWithContext } = useInstanceAiHandoff();

			const opened = await openThreadWithContext(
				'project-1',
				buildInstanceAiCredentialHandoffContext({
					credentialType: 'gmailOAuth2',
					displayName: 'Gmail OAuth2 API',
				}),
				{ source: 'credential_edit', origin: 'internal' },
				{ newTab: true },
			);

			expect(opened).toBe(false);
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(mocks.routerPush).toHaveBeenCalledWith({ name: 'InstanceAi' });
		});

		it('routes openThreadWithDraft to the assistant without minting a thread', async () => {
			const { openThreadWithDraft } = useInstanceAiHandoff();

			const opened = await openThreadWithDraft(
				'project-1',
				{ text: 'Suggest my preferences', prefillType: 'preferences_suggestion' },
				{ source: 'preferences_empty_state', origin: 'internal' },
			);

			expect(opened).toBe(false);
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(mocks.routerPush).toHaveBeenCalledWith({ name: 'InstanceAi' });
		});

		it('routes openWorkflowThread to the assistant without minting a thread', async () => {
			const { openWorkflowThread } = useInstanceAiHandoff();

			const opened = await openWorkflowThread(
				'project-1',
				{ type: 'workflow', id: 'wf-1', name: 'My Workflow' },
				{ source: 'canvas_action_button', origin: 'internal' },
			);

			expect(opened).toBe(false);
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(mocks.routerPush).toHaveBeenCalledWith({ name: 'InstanceAi' });
		});
	});
	describe('with the Assistant agent enabled', () => {
		const runtimeOf = (threadId: string) =>
			knownAssistantThreadRuntime(threadId, {
				assistantAgentEnabled: true,
				isAssistantThread: () => false,
			});

		beforeEach(() => {
			mocks.settings.isAssistantAgentEnabled = true;
		});

		it('provisions a launched thread without creating it on the current runtime', async () => {
			const threadId = await provisionLaunchedThread(
				'project-1',
				{
					message: 'Adjust template 42',
					authorship: { kind: 'prefill', prefillType: 'template_adjustment' },
				},
				{ source: 'website-template', origin: 'external', sourceContext: { templateId: '42' } },
			);

			expect(threadId).toBe('thread-1');
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(getAssistantAgentLaunch('thread-1')).toEqual({ projectId: 'project-1' });
			expect(mocks.telemetryTrack).toHaveBeenCalledWith('User launched Instance AI thread', {
				thread_id: 'thread-1',
				instance_id: 'instance-1',
				source: 'website-template',
				origin: 'external',
				template_id: '42',
				runtime: 'agents',
			});
			expect(consumePendingFirstMessage('thread-1')?.message).toBe('Adjust template 42');
		});

		it('keeps the subject of a launched thread for its first message', async () => {
			const subject = {
				type: 'app' as const,
				id: '019a4012-272c-7313-91af-5c94a3d819a9',
				projectId: 'project-1',
				name: 'Portal',
			};

			const threadId = await provisionLaunchedSubjectThread(subject, {
				source: 'app_builder_page',
				origin: 'internal',
			});

			expect(threadId).toBe('thread-1');
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(mocks.updateThreadMetadata).not.toHaveBeenCalled();
			expect(getAssistantAgentLaunch('thread-1')).toEqual({ projectId: 'project-1', subject });
			expect(mocks.telemetryTrack).toHaveBeenCalledWith(
				'User launched Instance AI thread',
				expect.objectContaining({ source: 'app_builder_page', runtime: 'agents' }),
			);
		});

		it('keeps the launch marker when its subject is not valid', () => {
			localStorage.setItem(
				'n8n-assistant-agent-launch:thread-x',
				JSON.stringify({ projectId: 'project-1', subject: { type: 'app', id: 'not-a-uuid' } }),
			);

			expect(getAssistantAgentLaunch('thread-x')).toEqual({ projectId: 'project-1' });
		});

		it('links a thread from a self-healing result to that result in the launch event', async () => {
			await provisionLaunchedThread(
				'project-1',
				{
					message: 'Continue this repair',
					authorship: { kind: 'prefill', prefillType: 'handoff_self_healing_report' },
				},
				{
					source: 'self_healing_result',
					origin: 'internal',
					sourceContext: { resultId: 'result-1', outcome: 'needs_you' },
				},
			);

			expect(mocks.telemetryTrack).toHaveBeenCalledWith('User launched Instance AI thread', {
				thread_id: 'thread-1',
				instance_id: 'instance-1',
				source: 'self_healing_result',
				origin: 'internal',
				result_id: 'result-1',
				result_kind: 'needs_you',
				runtime: 'agents',
			});
		});

		it('opens a thread that a new tab finds on the Assistant agent', async () => {
			await provisionWorkflowThread(
				'project-1',
				{ type: 'workflow', id: 'wf-1', name: 'My Workflow' },
				{ source: 'workflow_list_auto', origin: 'internal' },
			);
			// A new tab has no in-memory state, only localStorage.
			forgetAssistantAgentThread('thread-1');

			expect(runtimeOf('thread-1')).toEqual({ kind: 'assistant-agent', projectId: 'project-1' });
			expect(getPendingWorkflowAttachment('thread-1')?.id).toBe('wf-1');
			expect(consumePendingRedirectLanding('thread-1')).toBe(false);
		});

		it('stashes the opening message for the thread view instead of sending it', async () => {
			const prepare = vi.fn();

			const outcome = await useInstanceAiHandoff().startThread(
				'project-1',
				'The execution failed.',
				{ kind: 'prefill', prefillType: 'handoff_execution_error' },
				{ source: 'node_error_view', origin: 'internal' },
				[{ type: 'workflow', id: 'wf-1' }],
				prepare,
			);

			expect(outcome).toBe('started');
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(mocks.getOrCreateRuntime).not.toHaveBeenCalled();
			expect(mocks.sendMessage).not.toHaveBeenCalled();
			expect(prepare).not.toHaveBeenCalled();
			expect(mocks.routerPush).toHaveBeenCalledWith({
				name: 'InstanceAiThread',
				params: { threadId: 'thread-1' },
			});
			expect(consumePendingFirstMessage('thread-1')).toMatchObject({
				message: 'The execution failed.',
				attachments: [{ type: 'workflow', id: 'wf-1' }],
			});
		});

		it('drops the launch when the navigation to the thread fails', async () => {
			mocks.routerPush.mockResolvedValueOnce(new Error('Navigation aborted'));

			const outcome = await useInstanceAiHandoff().startThread(
				'project-1',
				'The execution failed.',
				{ kind: 'prefill', prefillType: 'handoff_execution_error' },
				{ source: 'node_error_view', origin: 'internal' },
			);

			expect(outcome).toBe('failed');
			expect(getAssistantAgentLaunch('thread-1')).toBeUndefined();
			expect(consumePendingFirstMessage('thread-1')).toBeNull();
			expect(runtimeOf('thread-1')).toBeUndefined();
		});

		it('opens a workflow thread without seeding a current-runtime thread', async () => {
			const prepare = vi.fn();

			const opened = await useInstanceAiHandoff().openWorkflowThread(
				'project-1',
				{ type: 'workflow', id: 'wf-1', name: 'My Workflow' },
				{ source: 'canvas_action_button', origin: 'internal' },
				prepare,
			);

			expect(opened).toBe(true);
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(prepare).not.toHaveBeenCalled();
			expect(getPendingWorkflowAttachment('thread-1')?.id).toBe('wf-1');
		});

		it('opens a thread with a composer draft', async () => {
			const opened = await useInstanceAiHandoff().openThreadWithDraft(
				'project-1',
				{ text: 'Suggest my preferences', prefillType: 'preferences_suggestion' },
				{ source: 'preferences_empty_state', origin: 'internal' },
			);

			expect(opened).toBe(true);
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(getAssistantAgentLaunch('thread-1')).toEqual({ projectId: 'project-1' });
			expect(mocks.telemetryTrack).toHaveBeenCalledWith(
				'User launched Instance AI thread',
				expect.objectContaining({ source: 'preferences_empty_state' }),
			);
			expect(getPendingComposerDraft('thread-1')?.text).toBe('Suggest my preferences');
		});

		it('opens a draft thread for canvas nodes without seeding a current-runtime thread', async () => {
			const threadId = await useInstanceAiHandoff().openThreadForDraft({
				id: 'wf-1',
				name: 'My Workflow',
				snapshot: { id: 'wf-1', name: 'My Workflow' } as never,
			});

			expect(threadId).toBe('thread-1');
			expect(mocks.syncThread).not.toHaveBeenCalled();
			expect(mocks.getOrCreateRuntime).not.toHaveBeenCalled();
			expect(getAssistantAgentLaunch('thread-1')).toEqual({ projectId: 'personal-1' });
			expect(mocks.telemetryTrack).toHaveBeenCalledWith(
				'User launched Instance AI thread',
				expect.objectContaining({ source: 'canvas_action_button' }),
			);
			expect(getPendingWorkflowAttachment('thread-1')?.id).toBe('wf-1');
		});
	});
});
