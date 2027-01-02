import { useRouter } from 'vue-router';
import { captureException } from '@sentry/vue';
import { v4 as uuidv4 } from 'uuid';
import {
	instanceAiAgentAttachmentSchema,
	instanceAiNodesAttachmentSchema,
	instanceAiWorkflowAttachmentSchema,
	type InstanceAiAgentAttachment,
	type InstanceAiHandoffContext,
	type InstanceAiNodesAttachment,
	type InstanceAiThreadOrigin,
	type InstanceAiThreadSource,
	type InstanceAiResourceAttachment,
	type InstanceAiThreadSubject,
	type InstanceAiWorkflowAttachment,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { jsonParse } from 'n8n-workflow';

import type { InstanceAiCredentialContext } from '@/app/composables/useInstanceAiEditorCapability';
import { shouldReportError } from '@/app/plugins/sentry';
import type { IWorkflowDb } from '@/Interface';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';

import {
	INSTANCE_AI_AGENT_BUILDER_TARGET_METADATA_KEY,
	INSTANCE_AI_APP_TARGETS_METADATA_KEY,
	INSTANCE_AI_MCP_SERVER_TARGET_METADATA_KEY,
	INSTANCE_AI_PENDING_AGENT_METADATA_KEY,
	INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY,
	INSTANCE_AI_THREAD_VIEW,
	INSTANCE_AI_VIEW,
} from '../constants';
import {
	clearAssistantAgentLaunch,
	forgetAssistantAgentThread,
	stashAssistantAgentLaunch,
} from '../assistantAgent/assistantAgentThreads';
import type { InstanceAiEmbedSubject } from '../embed/instanceAiEmbed.types';
import { useInstanceAiStore } from '../instanceAi.store';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { instanceAiResponseNow } from '../instanceAi.responseTiming';
import { useInstanceAiReady } from './useInstanceAiAvailability';
import {
	INSTANCE_AI_PREFILL_TYPE_FALLBACK,
	isInstanceAiPrefillTypeReported,
	isMessageAuthorship,
	type InstanceAiMessageAuthorship,
	type InstanceAiPrefillTypeReported,
} from '../prefills';

/** The existing credential id, when known, so the agent can act on it directly. */
function existingCredentialNote(credential: InstanceAiCredentialContext): string {
	return credential.id ? ` The existing credential id is \`${credential.id}\`.` : '';
}

/**
 * A recipe-created credential arrives pre-filled, so the visible question only
 * asks where to find the values — this text renders as the user's own message;
 * the paste-only steering travels invisibly in the handoff context.
 */
function templatedValuesQuestion(credential: InstanceAiCredentialContext): string {
	const titles = (credential.placeholderTitles ?? []).map((title) => `"${title}"`);
	const list =
		titles.length > 1
			? `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1]} values`
			: titles[0];
	return `Where do I find the ${list} for my "${credential.displayName}" credential?`;
}

/**
 * Opening question for a new-tab credential hand-off (credentials list, editor):
 * the new thread carries no workflow, so it names the credential setup modal as
 * the user's context. The node isn't carried into the new tab, so it isn't named.
 */
export function buildInstanceAiCredentialQuestion(credential: InstanceAiCredentialContext): string {
	if (credential.placeholderTitles?.length) {
		return templatedValuesQuestion(credential);
	}
	return `How do I set up the credentials for ${credential.displayName}?${existingCredentialNote(credential)} I'm looking at the credential setup modal.`;
}

/**
 * Opening question for an in-thread credential hand-off (the workflow artifact):
 * the workflow is already the thread's subject, so it names the node and omits
 * the modal context.
 */
export function buildInstanceAiArtifactCredentialQuestion(
	credential: InstanceAiCredentialContext,
): string {
	const node = credential.nodeName ? ` It's for the "${credential.nodeName}" node.` : '';
	if (credential.placeholderTitles?.length) {
		return `${templatedValuesQuestion(credential)}${node}`;
	}
	const setupContext = credential.setupContext ? ` ${credential.setupContext}` : '';
	return `How do I set up the credentials for ${credential.displayName}?${node}${existingCredentialNote(credential)}${setupContext}`;
}

const pendingFirstMessageKey = (threadId: string) => `n8n-instance-ai-first-message:${threadId}`;
const pendingHandoffContextKey = (threadId: string) =>
	`n8n-instance-ai-handoff-context:${threadId}`;
const pendingComposerDraftKey = (threadId: string) => `n8n-instance-ai-composer-draft:${threadId}`;
const pendingAgentAttachmentKey = (threadId: string) =>
	`n8n-instance-ai-agent-attachment:${threadId}`;
const pendingWorkflowAttachmentKey = (threadId: string) =>
	`n8n-instance-ai-workflow-attachment:${threadId}`;
const pendingRedirectLandingKey = (threadId: string) =>
	`n8n-instance-ai-redirect-landing:${threadId}`;

export interface PendingFirstMessage {
	message: string;
	attachments?: InstanceAiResourceAttachment[];
	context?: InstanceAiHandoffContext;
	responseStartedAtEpochMs?: number;
	/**
	 * Required so a new hand-off cannot stash an opener that reports as
	 * user-typed. Optional on the read path only, for stashes a previous
	 * deploy wrote — see `consumePendingFirstMessage`.
	 */
	authorship: InstanceAiMessageAuthorship;
}

export function buildInstanceAiCredentialHandoffContext(
	credential: InstanceAiCredentialContext,
): InstanceAiHandoffContext {
	return {
		source: 'credential-modal',
		credential: {
			credentialType: credential.credentialType,
			displayName: credential.displayName,
			...(credential.id ? { id: credential.id } : {}),
			...(credential.nodeName ? { nodeName: credential.nodeName } : {}),
			...(credential.nodeType ? { nodeType: credential.nodeType } : {}),
			...(credential.placeholderTitles?.length
				? { placeholderTitles: credential.placeholderTitles }
				: {}),
			...(credential.docsUrl ? { docsUrl: credential.docsUrl } : {}),
			...(credential.documentationUrl ? { documentationUrl: credential.documentationUrl } : {}),
			...(credential.oauthRedirectUrl ? { oauthRedirectUrl: credential.oauthRedirectUrl } : {}),
		},
	};
}

export function buildInstanceAiAgentPreviewHandoffContext(params: {
	agentId: string;
	threadId: string;
	agentName?: string;
	agentIcon?: string;
	sessionTitle?: string;
	executionId?: string;
	threadIds?: string[];
}): InstanceAiHandoffContext {
	return {
		source: 'agent-preview',
		agentId: params.agentId,
		threadId: params.threadId,
		...(params.agentName ? { agentName: params.agentName } : {}),
		...(params.agentIcon ? { agentIcon: params.agentIcon } : {}),
		...(params.sessionTitle ? { sessionTitle: params.sessionTitle } : {}),
		...(params.executionId ? { executionId: params.executionId } : {}),
		...(params.threadIds?.length ? { threadIds: params.threadIds } : {}),
	};
}

/** Where a launched thread came from — persisted on the thread and tracked by `syncThread`. */
export interface InstanceAiThreadLaunch {
	source: InstanceAiThreadSource;
	origin: InstanceAiThreadOrigin;
	sourceContext?: Record<string, unknown>;
}

/**
 * Stash the opening message for a thread the current context can't send itself
 * (a new tab, a router guard). The destination thread view consumes it after
 * hydration + SSE connect (see consumePendingFirstMessage) and sends it there.
 */
export function stashPendingFirstMessage(threadId: string, payload: PendingFirstMessage): void {
	localStorage.setItem(pendingFirstMessageKey(threadId), JSON.stringify(payload));
}

/**
 * Consume the opening message a new-tab hand-off stashed here. A separate window
 * can't send it (the destination loads before the BE persists it), so it does.
 */
export function consumePendingFirstMessage(threadId: string): PendingFirstMessage | null {
	const message = readPendingFirstMessage(threadId);
	clearPendingFirstMessage(threadId);
	return message;
}

/**
 * Read the stashed opening message and leave it in place. A view that can mount
 * twice for one navigation reads it with this, and removes it with
 * `claimPendingFirstMessage` only when it sends it.
 */
export function readPendingFirstMessage(threadId: string): PendingFirstMessage | null {
	const raw = localStorage.getItem(pendingFirstMessageKey(threadId));
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw) as Partial<PendingFirstMessage>;
		if (typeof parsed?.message !== 'string') return null;
		return {
			...parsed,
			message: parsed.message,
			// A stash written before openers were typed still has to replay: dropping it
			// would lose a message the user sent from another tab across a deploy. Every
			// stash comes from a hand-off, so an absent authorship is a pre-fill of an
			// unrecoverable type -- reporting it as user-typed would be the exact
			// misclassification the type exists to prevent.
			authorship: isMessageAuthorship(parsed.authorship)
				? parsed.authorship
				: { kind: 'prefill', prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK },
		};
	} catch {
		return null;
	}
}

export function stashPendingHandoffContext(
	threadId: string,
	context: InstanceAiHandoffContext,
): void {
	localStorage.setItem(pendingHandoffContextKey(threadId), JSON.stringify(context));
}

export function getPendingHandoffContext(threadId: string): InstanceAiHandoffContext | null {
	const raw = localStorage.getItem(pendingHandoffContextKey(threadId));
	if (!raw) return null;
	try {
		return JSON.parse(raw) as InstanceAiHandoffContext;
	} catch {
		clearPendingHandoffContext(threadId);
		return null;
	}
}

export function clearPendingHandoffContext(threadId: string): void {
	localStorage.removeItem(pendingHandoffContextKey(threadId));
}

export interface PendingComposerDraft {
	text: string;
	prefillType: InstanceAiPrefillTypeReported;
	/** The host's id for the pre-fill, which the message telemetry reports. */
	prefillId?: string;
}

export function stashPendingComposerDraft(threadId: string, draft: PendingComposerDraft): void {
	localStorage.setItem(pendingComposerDraftKey(threadId), JSON.stringify(draft));
}

/**
 * A draft is text the user is about to send, so it is never dropped for being
 * unreadable: anything that is not a recognisable envelope is treated as the
 * bare string a previous deploy stashed. Both surfaces that stash a draft are
 * hand-offs, so naming either would mis-attribute the other -- keep the text
 * and report the fallback type.
 */
export function getPendingComposerDraft(threadId: string): PendingComposerDraft | null {
	const raw = localStorage.getItem(pendingComposerDraftKey(threadId));
	if (!raw) return null;
	const legacy: PendingComposerDraft = {
		text: raw,
		prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK,
	};
	try {
		const parsed = JSON.parse(raw) as Partial<PendingComposerDraft>;
		// Only the type falls back. Rejecting the whole envelope over an
		// unrecognised type would put the raw JSON in the composer for the user to
		// send. The guard is the reported one, not the declarable one, so a draft
		// stashed under the fallback round-trips.
		if (typeof parsed?.text !== 'string') return legacy;
		return {
			text: parsed.text,
			prefillType: isInstanceAiPrefillTypeReported(parsed.prefillType)
				? parsed.prefillType
				: INSTANCE_AI_PREFILL_TYPE_FALLBACK,
			...(typeof parsed.prefillId === 'string' ? { prefillId: parsed.prefillId } : {}),
		};
	} catch {
		return legacy;
	}
}

export function clearPendingComposerDraft(threadId: string): void {
	localStorage.removeItem(pendingComposerDraftKey(threadId));
}

export function stashPendingAgentAttachment(
	threadId: string,
	attachment: InstanceAiAgentAttachment,
): void {
	localStorage.setItem(pendingAgentAttachmentKey(threadId), JSON.stringify(attachment));
}

export function getPendingAgentAttachment(threadId: string): InstanceAiAgentAttachment | null {
	const raw = localStorage.getItem(pendingAgentAttachmentKey(threadId));
	if (!raw) return null;
	try {
		const parsed = instanceAiAgentAttachmentSchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

export function clearPendingAgentAttachment(threadId: string): void {
	localStorage.removeItem(pendingAgentAttachmentKey(threadId));
}

/**
 * Stash a workflow the editor handed off without sending an opening turn. The
 * destination view restores it so the canvas opens and the first real prompt
 * carries the attachment.
 */
export function stashPendingWorkflowAttachment(
	threadId: string,
	attachment: InstanceAiWorkflowAttachment,
): void {
	localStorage.setItem(pendingWorkflowAttachmentKey(threadId), JSON.stringify(attachment));
}

export function getPendingWorkflowAttachment(
	threadId: string,
): InstanceAiWorkflowAttachment | null {
	const raw = localStorage.getItem(pendingWorkflowAttachmentKey(threadId));
	if (!raw) return null;
	try {
		const parsed = instanceAiWorkflowAttachmentSchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

export function clearPendingWorkflowAttachment(threadId: string): void {
	localStorage.removeItem(pendingWorkflowAttachmentKey(threadId));
}

/**
 * One-shot marker for a workflow-list auto redirect. The destination view
 * consumes it after hydration so the experiment can collapse the sidebar and
 * show its callout once. Thread metadata source persists forever, so it cannot
 * be the landing signal.
 */
export function stashPendingRedirectLanding(threadId: string): void {
	localStorage.setItem(pendingRedirectLandingKey(threadId), '1');
}

export function consumePendingRedirectLanding(threadId: string): boolean {
	const raw = localStorage.getItem(pendingRedirectLandingKey(threadId));
	if (!raw) return false;
	localStorage.removeItem(pendingRedirectLandingKey(threadId));
	return true;
}

export function clearPendingRedirectLanding(threadId: string): void {
	localStorage.removeItem(pendingRedirectLandingKey(threadId));
}

/** Drop a stashed opening message without sending it (e.g. its thread is gone). */
export function clearPendingFirstMessage(threadId: string): void {
	localStorage.removeItem(pendingFirstMessageKey(threadId));
}

/**
 * Remove the stashed opening message before it is sent. Returns false if it is
 * gone, because another view or a previous page load sent it already.
 */
export function claimPendingFirstMessage(threadId: string): boolean {
	if (localStorage.getItem(pendingFirstMessageKey(threadId)) === null) return false;
	clearPendingFirstMessage(threadId);
	return true;
}

const pendingDraftAttachmentKey = (threadId: string) =>
	`n8n-instance-ai-draft-attachment:${threadId}`;

export function stashPendingDraftAttachment(
	threadId: string,
	sets: InstanceAiNodesAttachment['sets'],
	workflowId: string,
): void {
	const attachment: InstanceAiNodesAttachment = { type: 'nodes', workflowId, sets };

	localStorage.setItem(pendingDraftAttachmentKey(threadId), JSON.stringify(attachment));
}

export function clearPendingDraftAttachment(threadId: string): void {
	localStorage.removeItem(pendingDraftAttachmentKey(threadId));
}

export function consumePendingDraftAttachment(threadId: string): InstanceAiNodesAttachment | null {
	const raw = localStorage.getItem(pendingDraftAttachmentKey(threadId));
	if (!raw) return null;
	localStorage.removeItem(pendingDraftAttachmentKey(threadId));

	const parsed = instanceAiNodesAttachmentSchema.safeParse(
		jsonParse(raw, { fallbackValue: undefined }),
	);
	return parsed.success ? parsed.data : null;
}

export function clearPendingThreadHandoff(threadId: string): void {
	clearAssistantAgentLaunch(threadId);
	forgetAssistantAgentThread(threadId);
	clearPendingHandoffContext(threadId);
	clearPendingComposerDraft(threadId);
	clearPendingAgentAttachment(threadId);
	clearPendingWorkflowAttachment(threadId);
	clearPendingRedirectLanding(threadId);
	clearPendingFirstMessage(threadId);
	clearPendingDraftAttachment(threadId);
}

/** Resolve the personal project a launched thread binds to, loading it on first use. */
export async function ensurePersonalProjectId(): Promise<string | null> {
	const projectsStore = useProjectsStore();
	if (!projectsStore.personalProject) {
		try {
			await projectsStore.getPersonalProject();
		} catch {
			return null;
		}
	}
	return projectsStore.personalProject?.id ?? null;
}

/**
 * The project of a workflow that a thread about it binds to. Starting a thread needs
 * read access to its project, and a workflow shared directly with a member stays in the
 * owner's personal project. So prefer a project of the workflow that the user is a
 * member of. Otherwise use the home project, which a global role can read.
 */
export function resolveWorkflowThreadProjectId(workflow: {
	homeProject?: { id: string } | null;
	sharedWithProjects?: ReadonlyArray<{ id: string }> | null;
}): string | undefined {
	const homeProjectId = workflow.homeProject?.id;
	const projectIds = [homeProjectId, ...(workflow.sharedWithProjects ?? []).map(({ id }) => id)];
	const { myProjects } = useProjectsStore();
	return projectIds.find((id) => myProjects.some((project) => project.id === id)) ?? homeProjectId;
}

function isAssistantAgentLaunch(): boolean {
	return useInstanceAiSettingsStore().isAssistantAgentEnabled;
}

/**
 * Mint the id of a new thread and create the thread on its runtime. An
 * Assistant agent thread exists on the server only after its first message, so
 * it gets a local launch marker instead. Throws if the thread is not created.
 */
async function createLaunchedThread(
	projectId: string,
	launch: InstanceAiThreadLaunch,
	subject?: InstanceAiThreadSubject,
): Promise<string> {
	const threadId = uuidv4();
	if (isAssistantAgentLaunch()) {
		const templateId = launch.sourceContext?.templateId;
		stashAssistantAgentLaunch(threadId, {
			projectId,
			source: launch.source,
			origin: launch.origin,
			sourceContext: launch.sourceContext,
			...(typeof templateId === 'string' ? { templateId } : {}),
			...(subject ? { subject } : {}),
		});
	} else {
		await useInstanceAiStore().syncThread(threadId, projectId, launch);
	}
	return threadId;
}

/**
 * Provision a launched thread the destination view will send for: mint the id,
 * persist it, and stash the opening message. Shared by the deep-link router
 * guard and the new-tab hand-off, which both hand off delivery to the view.
 * Returns the thread id, or null if persistence failed.
 */
export async function provisionLaunchedThread(
	projectId: string,
	payload: PendingFirstMessage,
	launch: InstanceAiThreadLaunch,
): Promise<string | null> {
	const pendingMessage = {
		...payload,
		responseStartedAtEpochMs: payload.responseStartedAtEpochMs ?? instanceAiResponseNow(),
	};
	let threadId: string;
	try {
		threadId = await createLaunchedThread(projectId, launch);
	} catch {
		return null;
	}
	stashPendingFirstMessage(threadId, pendingMessage);
	return threadId;
}

/**
 * Provision a thread bound to a workflow without sending an opening turn. The
 * destination view restores the attachment so the canvas opens and the first
 * real prompt carries it.
 */
export async function provisionWorkflowThread(
	projectId: string,
	attachment: InstanceAiWorkflowAttachment,
	launch: InstanceAiThreadLaunch,
): Promise<string | null> {
	let threadId: string;
	try {
		threadId = await createLaunchedThread(projectId, launch);
	} catch {
		return null;
	}
	stashPendingWorkflowAttachment(threadId, attachment);
	// The Assistant agent view does not show the redirect landing callout.
	if (launch.source === 'workflow_list_auto' && !isAssistantAgentLaunch()) {
		stashPendingRedirectLanding(threadId);
	}
	return threadId;
}

/** The n8n Cloud signup survey answers the onboarding thread reads, keyed like the cloud stores them. */
export interface InstanceAiOnboardingSurvey {
	what_team_are_you_on?: string;
}

/** The survey and where it came from, so telemetry can tell a `?team=` test run from a signup. */
export type InstanceAiOnboardingLaunch = {
	survey: InstanceAiOnboardingSurvey;
	surveySource: 'cloud' | 'url';
};

/**
 * Provision the agent-first onboarding thread for the `/assistant?source=onboarding` router
 * guard. The backend seeds the greeting and the first question card, so nothing is stashed for
 * the destination view to send. Returns the thread id, or null if persistence failed.
 *
 * Always on the current runtime: the Assistant agent cannot seed the greeting yet.
 */
export async function provisionOnboardingThread(
	projectId: string,
	launch: InstanceAiOnboardingLaunch | undefined,
): Promise<string | null> {
	const threadId = uuidv4();
	try {
		await useInstanceAiStore().syncThread(threadId, projectId, {
			source: 'onboarding',
			origin: 'external',
			sourceContext: launch,
		});
	} catch {
		return null;
	}
	return threadId;
}

/**
 * Mint a thread bound to a subject: the id, the target metadata (a pending
 * marker or a bound target), and — for the agent variant — the stashed
 * attachment the destination view resolves it with. `extraMetadata` merges
 * into the same write so binding a subject and recording where it opened from
 * (e.g. the agent-preview view) costs one round trip, not two.
 *
 * A supplied draft id keeps the mounted runtime available if binding fails.
 * Shared by `InstanceAiChatPanel` (embed/), which used to run this in two
 * separate steps.
 */
export async function provisionSubjectThread(
	subject: InstanceAiEmbedSubject,
	launch: InstanceAiThreadLaunch,
	extraMetadata?: Record<string, unknown>,
	draftThreadId?: string,
): Promise<string> {
	const store = useInstanceAiStore();
	const threadId = draftThreadId ?? uuidv4();
	await store.syncThread(threadId, subject.projectId, launch);

	let targetMetadata: Record<string, unknown> = {};
	if (subject.type === 'agent') {
		targetMetadata = subject.pending
			? {
					[INSTANCE_AI_PENDING_AGENT_METADATA_KEY]: {
						projectId: subject.projectId,
						agentId: subject.id,
					},
				}
			: {
					[INSTANCE_AI_AGENT_BUILDER_TARGET_METADATA_KEY]: {
						agentId: subject.id,
						projectId: subject.projectId,
						...(subject.name ? { name: subject.name } : {}),
					},
				};
	} else if (subject.type === 'app') {
		const target = {
			appId: subject.id,
			projectId: subject.projectId,
			...(subject.name ? { name: subject.name } : {}),
		};
		targetMetadata = subject.pending
			? { [INSTANCE_AI_PENDING_APP_TARGET_METADATA_KEY]: target }
			: { [INSTANCE_AI_APP_TARGETS_METADATA_KEY]: [target] };
	} else if (subject.type === 'mcpServer') {
		targetMetadata = {
			[INSTANCE_AI_MCP_SERVER_TARGET_METADATA_KEY]: {
				serverId: subject.id,
				projectId: subject.projectId,
				...(subject.name ? { name: subject.name } : {}),
			},
		};
	}

	try {
		await store.updateThreadMetadata(threadId, { ...targetMetadata, ...extraMetadata });
	} catch (error) {
		// The thread now exists server-side — leaving it target-less would strand
		// an unbound conversation the user never asked to start. Silent: the
		// caller already surfaces its own failure toast.
		await store.deleteThread(threadId, {
			silent: true,
			...(draftThreadId ? { preserveRuntime: true } : {}),
		});
		throw error;
	}

	if (subject.type === 'agent') stashPendingAgentAttachment(threadId, subject);

	return threadId;
}

/**
 * Provision a thread that starts on `subject`, on the runtime of the user. An
 * Assistant agent thread keeps the subject in its launch marker, and its first
 * message binds it on the server. A current Assistant thread binds it now.
 * Throws if the thread is not created.
 */
export async function provisionLaunchedSubjectThread(
	subject: InstanceAiThreadSubject,
	launch: InstanceAiThreadLaunch,
): Promise<string> {
	if (isAssistantAgentLaunch()) {
		return await createLaunchedThread(subject.projectId, launch, subject);
	}
	return await provisionSubjectThread(subject, launch);
}

export async function provisionContextOnlyThread(
	projectId: string,
	context: InstanceAiHandoffContext,
	launch: InstanceAiThreadLaunch,
	initialDraft?: PendingComposerDraft,
): Promise<string | null> {
	let threadId: string;
	try {
		threadId = await createLaunchedThread(projectId, launch);
	} catch {
		return null;
	}
	stashPendingHandoffContext(threadId, context);
	if (initialDraft) stashPendingComposerDraft(threadId, initialDraft);
	return threadId;
}

// One hand-off at a time across all entry points (module-level to share the guard).
let handoffInFlight = false;

/**
 * How `startThread` ended. `started` means the thread opened and no retry is safe.
 * `busy` means another hand-off was in flight and nothing ran. `setup` means it
 * routed to the Assistant setup instead.
 */
export type InstanceAiHandoffOutcome = 'started' | 'busy' | 'failed' | 'setup';

/**
 * Create a thread, optionally seed its runtime (`prepare`), send the opening turn,
 * and navigate to it. Shared by the capability adapters and the credentials list.
 */
export function useInstanceAiHandoff() {
	const instanceAiStore = useInstanceAiStore();
	const rootStore = useRootStore();
	const router = useRouter();
	const toast = useToast();
	const i18n = useI18n();
	const instanceAiReady = useInstanceAiReady();

	/**
	 * Setup isn't finished yet. An admin reaches these entry points before it is
	 * (they need the way in to complete it), so opening a thread here would send
	 * a turn no model can answer. Take them to the assistant instead, where
	 * onboarding takes over. Every hand-off funnels through here, so a new entry
	 * point inherits the gate instead of having to remember it.
	 */
	async function routeToSetup(): Promise<void> {
		await router.push({ name: INSTANCE_AI_VIEW });
	}

	function showOpenFailed() {
		toast.showError(
			new Error(i18n.baseText('instanceAi.handoff.openFailed.message')),
			i18n.baseText('instanceAi.handoff.openFailed.title'),
		);
	}

	/**
	 * Navigate to a thread this hand-off just created. If the navigation fails or
	 * is aborted, delete the thread so it doesn't linger unreached in the sidebar,
	 * and report the cause.
	 */
	async function navigateToNewThread(threadId: string): Promise<boolean> {
		let error: unknown;
		try {
			const failure = await router.push({ name: INSTANCE_AI_THREAD_VIEW, params: { threadId } });
			if (!failure) return true;
			error = failure;
		} catch (thrown) {
			error = thrown;
		}
		console.error('[instance-ai] Hand-off navigation failed', error);
		if (shouldReportError(error)) {
			captureException(error, { tags: { source: 'instance-ai-handoff' } });
		}
		clearPendingThreadHandoff(threadId);
		// Silent: the open-failed toast below already tells the user.
		await instanceAiStore.deleteThread(threadId, { silent: true });
		showOpenFailed();
		return false;
	}

	async function openThreadWithContext(
		projectId: string,
		context: InstanceAiHandoffContext,
		launch: InstanceAiThreadLaunch,
		options?: {
			newTab?: boolean;
			initialDraft?: PendingComposerDraft;
		},
	): Promise<boolean> {
		if (!instanceAiReady.value) {
			await routeToSetup();
			return false;
		}
		if (handoffInFlight) return false;
		handoffInFlight = true;
		try {
			const tab = options?.newTab ? window.open('', '_blank') : null;
			const threadId = await provisionContextOnlyThread(
				projectId,
				context,
				launch,
				options?.initialDraft,
			);
			if (!threadId) {
				tab?.close();
				showOpenFailed();
				return false;
			}
			const route = { name: INSTANCE_AI_THREAD_VIEW, params: { threadId } };
			if (tab) {
				tab.location.href = router.resolve(route).href;
			} else {
				await router.push(route);
			}
			return true;
		} finally {
			handoffInFlight = false;
		}
	}

	async function startThread(
		projectId: string,
		message: string,
		authorship: InstanceAiMessageAuthorship,
		launch: InstanceAiThreadLaunch,
		attachments?: InstanceAiResourceAttachment[],
		prepare?: (threadId: string) => void,
		options?: {
			newTab?: boolean;
			context?: InstanceAiHandoffContext;
		},
	): Promise<InstanceAiHandoffOutcome> {
		if (!instanceAiReady.value) {
			await routeToSetup();
			return 'setup';
		}
		// Drop re-entrant clicks — each call mints a fresh thread, so spam would duplicate.
		if (handoffInFlight) return 'busy';
		handoffInFlight = true;
		const responseStartedAtEpochMs = instanceAiResponseNow();
		try {
			// The Assistant agent view sends the stashed message too: its chat sends
			// the message, so no runtime can be seeded here.
			if (options?.newTab || isAssistantAgentLaunch()) {
				// Open the tab now, inside the click gesture, so it isn't popup-blocked.
				// The destination view sends the stashed message (sending here would
				// race backend persistence in the separate window).
				const tab = options?.newTab ? window.open('', '_blank') : null;
				const threadId = await provisionLaunchedThread(
					projectId,
					{ message, attachments, context: options?.context, authorship, responseStartedAtEpochMs },
					launch,
				);
				if (!threadId) {
					tab?.close();
					showOpenFailed();
					return 'failed';
				}
				if (tab) {
					tab.location.href = router.resolve({
						name: INSTANCE_AI_THREAD_VIEW,
						params: { threadId },
					}).href;
					return 'started';
				}
				// Popup blocked, or the same tab: the view here consumes the message.
				return (await navigateToNewThread(threadId)) ? 'started' : 'failed';
			}
			// Same tab: send through a runtime seeded here, which survives the navigation.
			const threadId = uuidv4();
			try {
				await instanceAiStore.syncThread(threadId, projectId, launch);
			} catch {
				showOpenFailed();
				return 'failed';
			}
			const thread = instanceAiStore.getOrCreateRuntime(threadId, projectId);
			prepare?.(threadId);
			if (!(await navigateToNewThread(threadId))) return 'failed';
			// Send only after the navigation lands, so a run never starts in a thread
			// the user can't see.
			void thread.sendMessage(message, {
				authorship,
				attachments,
				pushRef: rootStore.pushRef,
				handoffContext: options?.context,
				responseStartedAtEpochMs,
			});
			return 'started';
		} finally {
			handoffInFlight = false;
		}
	}

	/**
	 * Open a thread bound to a workflow without sending an opening turn. The
	 * canvas opens from the pending attachment; the first real prompt carries it.
	 */
	async function openWorkflowThread(
		projectId: string,
		attachment: InstanceAiWorkflowAttachment,
		launch: InstanceAiThreadLaunch,
		prepare?: (threadId: string) => void,
	): Promise<boolean> {
		if (!instanceAiReady.value) {
			await routeToSetup();
			return false;
		}
		if (handoffInFlight) return false;
		handoffInFlight = true;
		try {
			const threadId = await provisionWorkflowThread(projectId, attachment, launch);
			if (!threadId) {
				showOpenFailed();
				return false;
			}
			// `prepare` seeds a current-runtime thread, which an Assistant agent thread does not use.
			if (!isAssistantAgentLaunch()) prepare?.(threadId);
			return await navigateToNewThread(threadId);
		} finally {
			handoffInFlight = false;
		}
	}

	async function openThreadWithDraft(
		projectId: string,
		draft: PendingComposerDraft,
		launch: InstanceAiThreadLaunch,
	): Promise<boolean> {
		if (!instanceAiReady.value) {
			await routeToSetup();
			return false;
		}
		if (handoffInFlight) return false;
		handoffInFlight = true;
		try {
			let threadId: string;
			try {
				threadId = await createLaunchedThread(projectId, launch);
			} catch {
				showOpenFailed();
				return false;
			}
			stashPendingComposerDraft(threadId, draft);
			return await navigateToNewThread(threadId);
		} finally {
			handoffInFlight = false;
		}
	}

	async function openThreadForDraft(workflow?: {
		id: string;
		name?: string;
		snapshot?: IWorkflowDb;
		saved?: boolean;
	}): Promise<string | null> {
		if (handoffInFlight) return null;
		handoffInFlight = true;
		try {
			const projectId = await ensurePersonalProjectId();
			if (!projectId) return null;
			const launch: InstanceAiThreadLaunch = { source: 'canvas_action_button', origin: 'internal' };
			let threadId: string;
			try {
				threadId = await createLaunchedThread(projectId, launch);
			} catch {
				toast.showError(
					new Error(i18n.baseText('instanceAi.handoff.openFailed.message')),
					i18n.baseText('instanceAi.handoff.openFailed.title'),
				);
				return null;
			}
			if (workflow) {
				const attachment: InstanceAiWorkflowAttachment = {
					type: 'workflow',
					id: workflow.id,
					name: workflow.name || undefined,
				};
				// No opening turn — the attachment opens the canvas preview and rides
				// the user's first real prompt.
				stashPendingWorkflowAttachment(threadId, attachment);
				if (workflow.snapshot && !isAssistantAgentLaunch()) {
					instanceAiStore.getOrCreateRuntime(threadId, projectId).setPendingHandoff({
						workflowId: workflow.id,
						workflow: workflow.snapshot,
						workflowSaved: workflow.saved === true,
					});
				}
			}
			return threadId;
		} finally {
			handoffInFlight = false;
		}
	}

	return {
		startThread,
		openWorkflowThread,
		openThreadWithDraft,
		openThreadWithContext,
		openThreadForDraft,
		showOpenFailed,
	};
}
