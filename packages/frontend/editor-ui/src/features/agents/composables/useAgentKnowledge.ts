import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import type {
	AgentFileDto,
	AgentKnowledgeCollectionDto,
	KnowledgeFileContentDto,
} from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useToast } from '@n8n/composables/useToast';
import { MODAL_CONFIRM } from '@/app/constants';
import { uploadRejectionReports } from '@/features/shared/knowledge/knowledgeUploadChecks';
import {
	getKnowledgeStorageState,
	type KnowledgeStorageSummary,
} from '@/features/shared/knowledge/knowledgeStorage';
import { useDocumentVisibility } from '@/app/composables/useDocumentVisibility';
import { useKnowledgeUploadChecks } from '@/features/shared/knowledge/useKnowledgeUploadChecks';
import { fetchProjectCollections } from '@/features/shared/knowledge/collections.api';
import { useKnowledgeStorageLimitError } from '@/features/shared/knowledge/useKnowledgeStorageLimitError';
import { useAgentConfirmationModal } from './useAgentConfirmationModal';
import type { KnowledgeUploadClientFailureReason } from './useAgentTelemetry';
import {
	addAgentKnowledgeCollection,
	listAgentKnowledgeCollections,
	removeAgentKnowledgeCollection,
} from './useAgentApi';
import {
	deleteAgentFile,
	getAgentFileContent,
	listAgentFiles,
	uploadAgentFiles,
	warmAgentKnowledgeSandbox,
} from './useKnowledgeApi';
import type { AgentResource } from '../types';
import type { KnowledgeFileSummary } from '../utils/knowledgeFile';

/**
 * Telemetry seam for the knowledge file actions.
 */
export interface AgentKnowledgeTelemetry {
	trackStartedFileUpload: (fileCount: number) => void;
	trackRejectedFileUpload: (reason: KnowledgeUploadClientFailureReason, fileCount: number) => void;
}

export interface UseAgentKnowledgeDeps {
	projectId: Ref<string> | ComputedRef<string>;
	agentId: Ref<string> | ComputedRef<string>;
	/** The loaded agent. The sandbox warm-up needs a row to warm for. */
	agent: Ref<AgentResource | null>;
	/** Whether the host finished loading the agent. */
	initialized: Ref<boolean>;
	/** Whether the agent is still a local draft without a row. */
	isUnsaved: Ref<boolean>;
	/** Whether the backend offers the file knowledge base. */
	isKnowledgeBaseEnabled: ComputedRef<boolean>;
	/** Whether the collections of the knowledge base are on. */
	isCollectionsEnabled: ComputedRef<boolean>;
	/**
	 * The host's stale-target guard. A call captures its target at call time;
	 * the user may have switched agents before it resolves, and the result must
	 * not land on the new selection's state.
	 */
	isStaleAgentTarget: (targetProjectId: string, targetAgentId: string) => boolean;
	/** Creates the agent row when the agent is still a draft, so the upload has a target. */
	ensureAgentPersisted: () => Promise<void>;
	telemetry: AgentKnowledgeTelemetry;
}

/**
 * The knowledge of the agent open in the builder: the file list, the upload
 * with its client-side checks, the deletion, the sandbox warm-up and the
 * collections of the agent. The host
 * owns the agent and project identity and hands over its guards.
 */
export function useAgentKnowledge(deps: UseAgentKnowledgeDeps) {
	const locale = useI18n();
	const rootStore = useRootStore();
	const { showError, showMessage } = useToast();
	const { openAgentConfirmationModal } = useAgentConfirmationModal();
	const { checkUpload, limits } = useKnowledgeUploadChecks();
	const { showStorageLimitError } = useKnowledgeStorageLimitError();

	const agentFiles = ref<AgentFileDto[]>([]);
	const agentFilesLoading = ref(false);
	const agentFilesUploading = ref(false);
	const deletingAgentFileId = ref<string | null>(null);
	const lastKnowledgeSandboxWarmupKey = ref<string | null>(null);

	const agentCollections = ref<AgentKnowledgeCollectionDto[]>([]);
	const agentCollectionsLoading = ref(false);
	/**
	 * The add and remove requests that still run, keyed by agent and collection. An agent switch
	 * makes a new set, so a request from an earlier visit cannot change the current one.
	 */
	let busyCollectionIds = new Set<string>();
	const agentKey = (projectId: string, agentId: string) => `${projectId}/${agentId}/`;
	const isAgentBusy = (projectId: string, agentId: string) =>
		[...busyCollectionIds].some((key) => key.startsWith(agentKey(projectId, agentId)));
	const { next: nextCollectionsRead, invalidate: invalidateCollectionsRead } = useLatestFetch();

	async function fetchAgentFiles(
		targetProjectId: string = deps.projectId.value,
		targetAgentId: string = deps.agentId.value,
	) {
		if (!deps.isKnowledgeBaseEnabled.value) return;
		agentFilesLoading.value = true;
		try {
			const files = await listAgentFiles(rootStore.restApiContext, targetProjectId, targetAgentId);
			if (deps.isStaleAgentTarget(targetProjectId, targetAgentId)) return;
			agentFiles.value = files;
		} catch (error) {
			showError(error, locale.baseText('agents.builder.files.loadError'));
		} finally {
			if (!deps.isStaleAgentTarget(targetProjectId, targetAgentId)) {
				agentFilesLoading.value = false;
			}
		}
	}

	/**
	 * A read that returns while a request runs is dropped, because the server can answer before it
	 * applies the request. The last request to finish reads the list again.
	 */
	async function fetchAgentCollections(
		targetProjectId: string = deps.projectId.value,
		targetAgentId: string = deps.agentId.value,
	) {
		if (!deps.isCollectionsEnabled.value) return;
		const isLatest = nextCollectionsRead();
		agentCollectionsLoading.value = true;
		try {
			// The agent route answers 404 for a new agent, so the project route lists its collections.
			const list = deps.isUnsaved.value
				? await fetchProjectCollections(rootStore.restApiContext, targetProjectId)
				: await listAgentKnowledgeCollections(
						rootStore.restApiContext,
						targetProjectId,
						targetAgentId,
					);
			if (isLatest() && !isAgentBusy(targetProjectId, targetAgentId)) {
				agentCollections.value = list;
			}
		} catch (error) {
			if (isLatest()) {
				showError(error, locale.baseText('settings.context.collections.error.load'));
			}
		} finally {
			if (isLatest()) {
				agentCollectionsLoading.value = false;
			}
		}
	}

	function setCollectionUsedByAgent(collectionId: string, usedByAgent: boolean) {
		agentCollections.value = agentCollections.value.map((collection) =>
			collection.id === collectionId ? { ...collection, usedByAgent } : collection,
		);
	}

	/**
	 * The change shows at once, and a failed request puts the previous state back. A second click
	 * on the same collection waits for the first request. The first add saves a new agent, as the
	 * first file upload does.
	 */
	async function setCollectionMembership(collectionId: string, added: boolean) {
		const targetProjectId = deps.projectId.value;
		const targetAgentId = deps.agentId.value;
		const busyKey = agentKey(targetProjectId, targetAgentId) + collectionId;
		if (busyCollectionIds.has(busyKey)) return;
		const busy = busyCollectionIds;
		// A switch that a later load supersedes skips the reset, so the target is checked too.
		const isStale = () =>
			busy !== busyCollectionIds || deps.isStaleAgentTarget(targetProjectId, targetAgentId);
		busy.add(busyKey);
		setCollectionUsedByAgent(collectionId, added);
		try {
			if (deps.isUnsaved.value) {
				await deps.ensureAgentPersisted();
			}
			const request = added ? addAgentKnowledgeCollection : removeAgentKnowledgeCollection;
			await request(rootStore.restApiContext, targetProjectId, targetAgentId, collectionId);
		} catch (error) {
			if (isStale()) return;
			setCollectionUsedByAgent(collectionId, !added);
			showStorageLimitError(
				error,
				locale.baseText(
					added ? 'agents.builder.collections.addError' : 'agents.builder.collections.removeError',
				),
				{ subject: 'collection' },
			);
		} finally {
			// Reads of this agent were dropped while it was busy, so its list is read again while it is open.
			if (busy === busyCollectionIds) {
				busy.delete(busyKey);
				if (!isStale() && !isAgentBusy(targetProjectId, targetAgentId)) {
					void fetchAgentCollections(targetProjectId, targetAgentId);
				}
			}
		}
	}

	const ownBytes = computed(() =>
		agentFiles.value.reduce((total, file) => total + file.fileSizeBytes, 0),
	);
	// Retrieval ignores collections while they are off, so they do not count then.
	const collectionsBytes = computed(() =>
		deps.isCollectionsEnabled.value
			? agentCollections.value
					.filter(({ usedByAgent }) => usedByAgent)
					.reduce((total, { totalSizeBytes }) => total + totalSizeBytes, 0)
			: 0,
	);
	const usedBytes = computed(() => ownBytes.value + collectionsBytes.value);
	const limitBytes = computed(() => limits.value.maxTotalSizeBytes);
	const availableBytes = computed(() => Math.max(0, limitBytes.value - usedBytes.value));
	const storageState = computed(() => getKnowledgeStorageState(usedBytes.value, limitBytes.value));
	const storage = computed<KnowledgeStorageSummary>(() => ({
		state: storageState.value,
		ownBytes: ownBytes.value,
		collectionsBytes: collectionsBytes.value,
		usedBytes: usedBytes.value,
		limitBytes: limitBytes.value,
		availableBytes: availableBytes.value,
	}));

	// The collections flag can resolve after the page loads, so the list is read once it turns on.
	watch(deps.isCollectionsEnabled, (enabled) => {
		if (enabled && deps.initialized.value) void fetchAgentCollections();
	});

	// Another tab can free or fill storage, so returning to this tab reads the total again.
	useDocumentVisibility().onDocumentVisible(() => {
		if (!deps.initialized.value) return;
		if (!deps.isUnsaved.value && !agentFilesLoading.value) void fetchAgentFiles();
		if (!agentCollectionsLoading.value) void fetchAgentCollections();
	});

	async function uploadFiles(files: File[]) {
		if (files.length === 0) return;
		deps.telemetry.trackStartedFileUpload(files.length);

		const check = checkUpload(files, 'agent', { existingSizeBytes: usedBytes.value });
		const { accepted, rejection } = check;
		for (const { reason, fileCount } of uploadRejectionReports(check)) {
			deps.telemetry.trackRejectedFileUpload(reason, fileCount);
		}
		if (rejection) {
			return;
		}
		if (accepted.length === 0) {
			return;
		}

		const targetProjectId = deps.projectId.value;
		const targetAgentId = deps.agentId.value;
		agentFilesUploading.value = true;
		try {
			await deps.ensureAgentPersisted();
			const uploadedFiles = await uploadAgentFiles(
				rootStore.restApiContext,
				targetProjectId,
				targetAgentId,
				accepted,
			);
			if (deps.isStaleAgentTarget(targetProjectId, targetAgentId)) return;
			const existingById = new Map(agentFiles.value.map((file) => [file.id, file]));
			for (const file of uploadedFiles) {
				existingById.set(file.id, file);
			}
			agentFiles.value = Array.from(existingById.values()).sort(
				(a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
			);
			showMessage({
				title: locale.baseText('agents.builder.files.uploaded'),
				type: 'success',
			});
		} catch (error) {
			showStorageLimitError(error, locale.baseText('agents.builder.files.uploadError'), {
				subject: 'files',
			});
		} finally {
			if (!deps.isStaleAgentTarget(targetProjectId, targetAgentId)) {
				agentFilesUploading.value = false;
			}
		}
	}

	async function deleteFile(file: AgentFileDto) {
		if (deletingAgentFileId.value !== null) return;

		// The confirmation stays open when the route changes, so delete from the agent that the user saw.
		const targetProjectId = deps.projectId.value;
		const targetAgentId = deps.agentId.value;
		const confirmation = await openAgentConfirmationModal({
			title: locale.baseText('agents.builder.files.deleteModal.title', {
				interpolate: { name: file.fileName },
			}),
			description: locale.baseText('agents.builder.files.deleteModal.description', {
				interpolate: { name: file.fileName },
			}),
			confirmButtonText: locale.baseText('agents.builder.files.deleteModal.button.delete'),
			cancelButtonText: locale.baseText('generic.cancel'),
		});
		if (confirmation !== MODAL_CONFIRM) return;

		deletingAgentFileId.value = file.id;
		try {
			await deleteAgentFile(rootStore.restApiContext, targetProjectId, targetAgentId, file.id);
			if (deps.isStaleAgentTarget(targetProjectId, targetAgentId)) return;
			agentFiles.value = agentFiles.value.filter((agentFile) => agentFile.id !== file.id);
			showMessage({
				title: locale.baseText('agents.builder.files.deleted'),
				type: 'success',
			});
		} catch (error) {
			showError(error, locale.baseText('agents.builder.files.deleteError'));
		} finally {
			if (deletingAgentFileId.value === file.id) {
				deletingAgentFileId.value = null;
			}
		}
	}

	function warmKnowledgeSandbox() {
		if (!deps.initialized.value || !deps.isKnowledgeBaseEnabled.value || !deps.agent.value) return;
		// No agent row to warm a sandbox for yet.
		if (deps.isUnsaved.value) return;

		const targetProjectId = deps.projectId.value;
		const targetAgentId = deps.agentId.value;
		const warmupKey = `${targetProjectId}:${targetAgentId}`;
		if (lastKnowledgeSandboxWarmupKey.value === warmupKey) return;
		lastKnowledgeSandboxWarmupKey.value = warmupKey;

		void warmAgentKnowledgeSandbox(rootStore.restApiContext, targetProjectId, targetAgentId).catch(
			() => {
				if (!deps.isStaleAgentTarget(targetProjectId, targetAgentId)) {
					lastKnowledgeSandboxWarmupKey.value = null;
				}
			},
		);
	}

	async function loadFileContent(file: KnowledgeFileSummary): Promise<KnowledgeFileContentDto> {
		return await getAgentFileContent(
			rootStore.restApiContext,
			deps.projectId.value,
			deps.agentId.value,
			file.id,
		);
	}

	/** Clears the files state when the host switches to another agent. */
	function reset() {
		agentFiles.value = [];
		agentFilesLoading.value = false;
		agentFilesUploading.value = false;
		deletingAgentFileId.value = null;
		agentCollections.value = [];
		agentCollectionsLoading.value = false;
		busyCollectionIds = new Set();
		invalidateCollectionsRead();
	}

	return {
		agentFiles,
		agentFilesLoading,
		agentFilesUploading,
		deletingAgentFileId,
		agentCollections,
		agentCollectionsLoading,
		storage,
		fetchAgentFiles,
		fetchAgentCollections,
		setCollectionMembership,
		uploadFiles,
		deleteFile,
		loadFileContent,
		warmKnowledgeSandbox,
		reset,
	};
}
