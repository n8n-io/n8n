import { useStorage } from '@vueuse/core';

import type { IWorkflowDb } from '@/Interface';

/**
 * The flow keeps one draft workflow for each user. A reload, a second tab and a new visit to the
 * flow open the same draft again, so they do not fill the workflow list with copies.
 */
const STORAGE_KEY_PREFIX = 'N8N_FORCE_FIRST_WORKFLOW_DRAFT';

const storageKey = (userId: string) => `${STORAGE_KEY_PREFIX}:${userId}`;

// The writes are synchronous, so a read right after a write sees the new id.
const draftStorage = (userId: string) =>
	useStorage<string | null>(storageKey(userId), null, undefined, {
		flush: 'sync',
		writeDefaults: false,
	});

export function readDraftId(userId: string): string | undefined {
	return draftStorage(userId).value ?? undefined;
}

export function rememberDraftId(userId: string, workflowId: string) {
	draftStorage(userId).value = workflowId;
}

/** Called when the draft is published. A published workflow is the user's, and it is not a draft. */
export function forgetDraftId(userId: string) {
	draftStorage(userId).value = null;
}

export type DraftWorkflow = Pick<IWorkflowDb, 'id' | 'versionId'>;

/** A draft can be used again while it is there, not archived, and not published. */
export function isReusableDraft(
	workflow: Pick<IWorkflowDb, 'isArchived' | 'active' | 'activeVersionId'>,
): boolean {
	return !workflow.isArchived && !workflow.active && !workflow.activeVersionId;
}

interface OpenDraftOptions {
	userId: string;
	fetchWorkflow: (
		id: string,
	) => Promise<Pick<IWorkflowDb, 'id' | 'versionId' | 'isArchived' | 'active' | 'activeVersionId'>>;
	/** Puts the starting content in a draft that the flow uses again. */
	resetWorkflow: (id: string, versionId: string) => Promise<Pick<IWorkflowDb, 'versionId'>>;
	createWorkflow: () => Promise<DraftWorkflow>;
}

// Two openings at the same time, for example from a quick double mount, share one result.
const openings = new Map<string, Promise<DraftWorkflow>>();

/** Opens the draft of the user. It makes a new one when there is none that the flow can use. */
export async function openDraft(options: OpenDraftOptions): Promise<DraftWorkflow> {
	const running = openings.get(options.userId);
	if (running) return await running;

	const opening = findOrCreateDraft(options);
	openings.set(options.userId, opening);
	try {
		return await opening;
	} finally {
		openings.delete(options.userId);
	}
}

async function findOrCreateDraft({
	userId,
	fetchWorkflow,
	resetWorkflow,
	createWorkflow,
}: OpenDraftOptions): Promise<DraftWorkflow> {
	const storedId = readDraftId(userId);

	if (storedId) {
		try {
			const draft = await fetchWorkflow(storedId);
			if (isReusableDraft(draft)) {
				const reset = await resetWorkflow(draft.id, draft.versionId);
				return { id: draft.id, versionId: reset.versionId };
			}
		} catch {
			// The draft was deleted, or the user cannot open it. A new one takes its place.
		}
	}

	const created = await createWorkflow();
	rememberDraftId(userId, created.id);
	return created;
}
