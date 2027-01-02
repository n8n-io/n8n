import { nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { InstanceAiWorkflowAttachment } from '@n8n/api-types';

import type {
	InstanceAiCredentialContext,
	InstanceAiEditorActionSource,
	InstanceAiEditorCapability,
	InstanceAiWorkflowOpener,
} from '@/app/composables/useInstanceAiEditorCapability';
import { useWorkflowSaving } from '@/app/composables/useWorkflowSaving';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { createExecutionDataId, useExecutionDataStore } from '@/app/stores/executionData.store';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import { useUIStore } from '@/app/stores/ui.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useNDVStore } from '@/features/ndv/shared/ndv.store';

import {
	EXECUTION_FAILED_HANDOFF_MESSAGE,
	INSTANCE_AI_PROJECT_ID_QUERY,
	INSTANCE_AI_SOURCE_QUERY,
	INSTANCE_AI_VIEW,
} from '../constants';
import { useInstanceAiStore } from '../instanceAi.store';
import {
	buildInstanceAiCredentialHandoffContext,
	buildInstanceAiCredentialQuestion,
	resolveWorkflowThreadProjectId,
	useInstanceAiHandoff,
} from './useInstanceAiHandoff';

/**
 * The standalone editor's `InstanceAiEditorCapability` (behavior; visibility is the
 * `instanceAi` `EditorFeature`). `openWorkflow` hands the current workflow (+ shown
 * execution) to Instance AI in the same tab — an unsaved canvas falls back to home.
 * `openCredential` opens a new tab with just the credential question. Provide the
 * result from an editor host (e.g. `WorkflowLayout`).
 */
export function useInstanceAiHandoffCapability(): InstanceAiEditorCapability {
	const instanceAiStore = useInstanceAiStore();
	const documentStore = injectWorkflowDocumentStore();
	const workflowsListStore = useWorkflowsListStore();
	const projectsStore = useProjectsStore();
	const route = useRoute();
	const router = useRouter();
	const telemetry = useTelemetry();
	const uiStore = useUIStore();
	const { saveCurrentWorkflow } = useWorkflowSaving({ router });
	const { startThread, openWorkflowThread } = useInstanceAiHandoff();

	/**
	 * The execution currently shown in the editor: the debug route's execution,
	 * a live/just-finished run, or the displayed past run — in that order.
	 */
	function resolveEditorExecutionId(): string | undefined {
		const routeExecutionId = route.params.executionId;
		if (typeof routeExecutionId === 'string' && routeExecutionId !== '') {
			return routeExecutionId;
		}
		const executionState = useWorkflowExecutionStateStore(documentStore.value.documentId);
		if (typeof executionState.activeExecutionId === 'string') {
			return executionState.activeExecutionId;
		}
		if (typeof executionState.displayedExecutionId === 'string') {
			return executionState.displayedExecutionId;
		}
		return undefined;
	}

	/**
	 * `initializeWorkspaceForNewWorkflow` seeds homeProject from the current project, so
	 * this holds for an unsaved canvas too. Sharing-unlicensed instances omit homeProject
	 * from the workflow response, so fall back to the personal project (their only one).
	 */
	function resolveEditorProjectId(): string | undefined {
		return resolveWorkflowThreadProjectId(documentStore.value) ?? projectsStore.personalProject?.id;
	}

	/**
	 * Whether the editor's workflow exists on the backend — a new workflow has a
	 * temporary id before it's saved, so the id alone isn't enough.
	 */
	function persistedWorkflow(): { workflowId: string; projectId: string } | null {
		const workflowId = documentStore.value.workflowId;
		const projectId = resolveEditorProjectId();
		const isPersisted = !!workflowId && !!workflowsListStore.getWorkflowById(workflowId)?.id;
		return isPersisted && workflowId && projectId ? { workflowId, projectId } : null;
	}

	/**
	 * Hand the editor's (persisted) workflow off to a new thread: attach it (+ the
	 * shown execution, except with an opener), seed both for the artifact, and —
	 * when there is a real ask — send the opener message, or the failed-execution
	 * ask, as the opening turn. A plain hand-off opens the thread without an LLM
	 * greeting; the workflow rides the user's first prompt.
	 */
	async function handOffWorkflow(
		opener: InstanceAiWorkflowOpener | undefined,
		source: InstanceAiEditorActionSource,
		workflowId: string,
		projectId: string,
		newTab = false,
	): Promise<void> {
		const doc = documentStore.value;
		// A hand-off with an opener carries its own context, and a run on the canvas may predate it.
		const executionId = opener ? undefined : resolveEditorExecutionId();
		const attachment: InstanceAiWorkflowAttachment = {
			type: 'workflow',
			id: workflowId,
			name: doc.name || undefined,
			...(executionId ? { executionId } : {}),
		};
		// Snapshot now — the editor's stores are disposed on teardown — so the artifact
		// seeds it without a refetch. Omitted if not loaded, leaving a fetch fallback.
		const executionSnapshot = executionId
			? useExecutionDataStore(createExecutionDataId(executionId)).getExecutionSnapshot()
			: null;
		// An error hand-off (the node-error view, or a failed run shown on the canvas)
		// asks the agent to investigate; a plain hand-off opens without an opening turn.
		const executionFailed =
			executionSnapshot?.status === 'error' || executionSnapshot?.status === 'crashed';
		const openingMessage =
			opener?.message || (executionFailed ? EXECUTION_FAILED_HANDOFF_MESSAGE : '');
		// Close any open NDV before navigating. Otherwise its children unmount during
		// the route change — after the workflow document store is gone — and throw via
		// injectNDVStore(), aborting the navigation and leaving a blank screen. No-op
		// when nothing is open (e.g. the canvas action button).
		const ndvStore = useNDVStore(documentStore.value.documentId);
		const openNodeName = ndvStore.activeNode?.name;
		const nodeVersionChanges = ndvStore.nodeVersionChanges;
		if (ndvStore.activeNode) {
			ndvStore.unsetActiveNodeName();
			await nextTick();
		}

		const prepare = (threadId: string) => {
			instanceAiStore.getOrCreateRuntime(threadId, projectId).setPendingHandoff({
				workflowId,
				workflow: doc.getSnapshot(),
				// `persistedWorkflow` found this workflow on the server before the hand-off.
				workflowSaved: true,
				execution: executionSnapshot?.workflowId === workflowId ? executionSnapshot : undefined,
			});
		};
		const launch = {
			source,
			origin: 'internal' as const,
			sourceContext: {
				workflowId,
				...(executionId ? { executionId } : {}),
			},
		};

		if (openingMessage) {
			const outcome = await startThread(
				projectId,
				openingMessage,
				{ kind: 'prefill', prefillType: opener?.prefillType ?? 'handoff_execution_error' },
				launch,
				[attachment],
				prepare,
				{ newTab, ...(opener?.context ? { context: opener.context } : {}) },
			);
			// A failed start loses the opener, so the panel and its version change banner open
			// again, unless the user opened another node meanwhile. A busy start does not reopen.
			if (outcome === 'failed' && opener && openNodeName && !ndvStore.activeNode) {
				ndvStore.nodeVersionChanges = nodeVersionChanges;
				ndvStore.setActiveNodeName(openNodeName, 'other');
			}
		} else {
			await openWorkflowThread(projectId, attachment, launch, prepare);
		}
		telemetry.track('Instance AI opened from editor', {
			source,
			workflow_id: workflowId,
			execution_id: executionId ?? null,
		});
	}

	async function openWorkflow(
		source: InstanceAiEditorActionSource,
		opener?: InstanceAiWorkflowOpener,
	): Promise<void> {
		// The opener describes editor state, so the server copy must match it first.
		if (opener && (uiStore.stateIsDirty || !persistedWorkflow())) {
			if (!(await saveCurrentWorkflow({}, false))) return;
		}
		const persisted = persistedWorkflow();
		// Hand off only persisted workflows — the agent can't act on one the server
		// doesn't know, and an unsaved canvas is a "build something new" intent.
		if (!persisted) {
			const projectId = resolveEditorProjectId();
			telemetry.track('Instance AI opened from editor', {
				source,
				workflow_id: null,
				execution_id: null,
			});
			// EmptyView creates the thread on the first message, so both have to survive the
			// navigation. The source keeps the eventual syncThread from attributing the
			// thread to assistant_page instead of the canvas entry point.
			await router.push({
				name: INSTANCE_AI_VIEW,
				query: {
					[INSTANCE_AI_SOURCE_QUERY]: source,
					...(projectId ? { [INSTANCE_AI_PROJECT_ID_QUERY]: projectId } : {}),
				},
			});
			return;
		}
		await handOffWorkflow(opener, source, persisted.workflowId, persisted.projectId);
	}

	async function openCredential(
		credential: InstanceAiCredentialContext,
		source: InstanceAiEditorActionSource,
	): Promise<boolean> {
		const question = buildInstanceAiCredentialQuestion(credential);
		// A new tab with just the question (no workflow/execution) so the user keeps the
		// credential form open beside the chat.
		const projectId = resolveEditorProjectId();
		if (!projectId) {
			await router.push({
				name: INSTANCE_AI_VIEW,
				query: { [INSTANCE_AI_SOURCE_QUERY]: source },
			});
			return false;
		}
		await startThread(
			projectId,
			question,
			{ kind: 'prefill', prefillType: 'handoff_credential_setup' },
			{ source, origin: 'internal' },
			undefined,
			undefined,
			{
				newTab: true,
				context: buildInstanceAiCredentialHandoffContext(credential),
			},
		);
		telemetry.track('Instance AI opened from editor', {
			source,
			workflow_id: null,
			execution_id: null,
		});
		// New tab → keep the credential modal open so the user can finish the form.
		return false;
	}

	return { openWorkflow, openCredential };
}
