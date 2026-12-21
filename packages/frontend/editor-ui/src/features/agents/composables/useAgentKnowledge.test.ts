import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { computed, ref } from 'vue';
import {
	MAX_AGENT_FILE_SIZE_BYTES,
	MAX_AGENT_FILE_SIZE_MB,
	MAX_AGENT_FILES_PER_UPLOAD,
	MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES,
	MAX_AGENT_KNOWLEDGE_BASE_SIZE_GB,
	type AgentFileDto,
	type AgentKnowledgeCollectionDto,
	type FrontendModuleSettings,
} from '@n8n/api-types';

import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { MODAL_CANCEL, MODAL_CONFIRM } from '@/app/constants';
import { useAgentKnowledge, type UseAgentKnowledgeDeps } from './useAgentKnowledge';
import type { AgentResource } from '../types';

const { baseTextSpy } = vi.hoisted(() => ({
	baseTextSpy: vi.fn((key: string) => key),
}));
vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: baseTextSpy }),
}));

const { visibleHandlers } = vi.hoisted(() => ({ visibleHandlers: [] as Array<() => void> }));
vi.mock('@/app/composables/useDocumentVisibility', () => ({
	useDocumentVisibility: () => ({
		onDocumentVisible: (handler: () => void) => visibleHandlers.push(handler),
	}),
}));
const returnToTab = () => visibleHandlers.forEach((handler) => handler());

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost:5678' } }),
}));

const { settingsStoreState } = vi.hoisted(() => ({
	settingsStoreState: { moduleSettings: {} as FrontendModuleSettings },
}));
vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => settingsStoreState,
}));

const { showErrorSpy, showMessageSpy } = vi.hoisted(() => ({
	showErrorSpy: vi.fn(),
	showMessageSpy: vi.fn(),
}));
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorSpy, showMessage: showMessageSpy }),
}));

const { openAgentConfirmationModalSpy } = vi.hoisted(() => ({
	openAgentConfirmationModalSpy: vi.fn(),
}));
vi.mock('./useAgentConfirmationModal', () => ({
	useAgentConfirmationModal: () => ({
		openAgentConfirmationModal: openAgentConfirmationModalSpy,
	}),
}));

const {
	listAgentFilesMock,
	uploadAgentFilesMock,
	deleteAgentFileMock,
	getAgentFileContentMock,
	warmSandboxMock,
} = vi.hoisted(() => ({
	listAgentFilesMock: vi.fn(),
	uploadAgentFilesMock: vi.fn(),
	deleteAgentFileMock: vi.fn(),
	getAgentFileContentMock: vi.fn(),
	warmSandboxMock: vi.fn(),
}));
vi.mock('./useKnowledgeApi', () => ({
	listAgentFiles: listAgentFilesMock,
	uploadAgentFiles: uploadAgentFilesMock,
	deleteAgentFile: deleteAgentFileMock,
	getAgentFileContent: getAgentFileContentMock,
	warmAgentKnowledgeSandbox: warmSandboxMock,
}));

const {
	listCollectionsMock,
	addCollectionMock,
	removeCollectionMock,
	fetchProjectCollectionsMock,
} = vi.hoisted(() => ({
	listCollectionsMock: vi.fn(),
	addCollectionMock: vi.fn(),
	removeCollectionMock: vi.fn(),
	fetchProjectCollectionsMock: vi.fn(),
}));
vi.mock('./useAgentApi', () => ({
	listAgentKnowledgeCollections: listCollectionsMock,
	addAgentKnowledgeCollection: addCollectionMock,
	removeAgentKnowledgeCollection: removeCollectionMock,
}));
vi.mock('@/features/shared/knowledge/collections.api', () => ({
	fetchProjectCollections: fetchProjectCollectionsMock,
}));

const MB = 1024 * 1024;

function makeCollection(id: string, usedByAgent = false): AgentKnowledgeCollectionDto {
	return {
		id,
		name: `Collection ${id}`,
		description: null,
		fileCount: 3,
		totalSizeBytes: 1024,
		usedByAgent,
	};
}

function makeFile(name: string, size?: number) {
	const file = new File(['x'], name, { type: 'text/plain' });
	if (size !== undefined) {
		Object.defineProperty(file, 'size', { value: size });
	}
	return file;
}

function makeAgentFile(overrides: Partial<AgentFileDto> = {}): AgentFileDto {
	return {
		id: 'file-1',
		agentId: 'a1',
		fileName: 'existing.txt',
		mimeType: 'text/plain',
		fileSizeBytes: 4,
		createdAt: '2026-06-01T10:00:00.000Z',
		...overrides,
	};
}

function setup(overrides: Partial<UseAgentKnowledgeDeps> = {}) {
	const telemetry = {
		trackStartedFileUpload: vi.fn(),
		trackRejectedFileUpload: vi.fn(),
	};
	const projectId = ref('p1');
	const agentId = ref('a1');
	// The host's guard: a call made for another agent or project is stale. A test
	// "navigates" by changing the ids while a request is in flight.
	const isStaleAgentTarget = vi.fn(
		(targetProjectId: string, targetAgentId: string) =>
			projectId.value !== targetProjectId || agentId.value !== targetAgentId,
	);
	const ensureAgentPersisted = vi.fn().mockResolvedValue(undefined);
	const deps: UseAgentKnowledgeDeps = {
		projectId,
		agentId,
		agent: ref<AgentResource | null>({ id: 'a1' } as AgentResource),
		initialized: ref(true),
		isUnsaved: ref(false),
		isKnowledgeBaseEnabled: computed(() => true),
		isCollectionsEnabled: computed(() => true),
		isStaleAgentTarget,
		ensureAgentPersisted,
		telemetry,
		...overrides,
	};
	return { knowledge: useAgentKnowledge(deps), deps, agentId, telemetry };
}

describe('useAgentKnowledge', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		visibleHandlers.length = 0;
		settingsStoreState.moduleSettings = {};
		listAgentFilesMock.mockResolvedValue([]);
		uploadAgentFilesMock.mockResolvedValue([]);
		deleteAgentFileMock.mockResolvedValue(undefined);
		warmSandboxMock.mockResolvedValue({ accepted: true });
		openAgentConfirmationModalSpy.mockResolvedValue(MODAL_CONFIRM);
		// The mocks keep the server state, as the composable reads the list again after a change.
		let server = [makeCollection('a', true), makeCollection('b')];
		const setOnServer = (id: string, usedByAgent: boolean) => {
			server = server.map((item) => (item.id === id ? { ...item, usedByAgent } : item));
			return { success: true };
		};
		listCollectionsMock.mockImplementation(async () => server);
		addCollectionMock.mockImplementation(async (_context, _projectId, _agentId, id: string) =>
			setOnServer(id, true),
		);
		removeCollectionMock.mockImplementation(async (_context, _projectId, _agentId, id: string) =>
			setOnServer(id, false),
		);
	});

	describe('collections', () => {
		const usedIds = (knowledge: ReturnType<typeof setup>['knowledge']) =>
			knowledge.agentCollections.value.filter((c) => c.usedByAgent).map((c) => c.id);

		it('loads the collections of the agent', async () => {
			const { knowledge } = setup();

			await knowledge.fetchAgentCollections();

			expect(listCollectionsMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1');
			expect(usedIds(knowledge)).toEqual(['a']);
			expect(knowledge.agentCollectionsLoading.value).toBe(false);
		});

		it('does nothing while collections are off', async () => {
			const { knowledge } = setup({ isCollectionsEnabled: computed(() => false) });

			await knowledge.fetchAgentCollections();

			expect(listCollectionsMock).not.toHaveBeenCalled();
		});

		it('reports a failed load', async () => {
			listCollectionsMock.mockRejectedValue(new Error('boom'));
			const { knowledge } = setup();

			await knowledge.fetchAgentCollections();

			expect(showErrorSpy).toHaveBeenCalledWith(
				expect.any(Error),
				'settings.context.collections.error.load',
			);
		});

		it('shows an add at once and keeps it', async () => {
			const { knowledge } = setup();
			await knowledge.fetchAgentCollections();

			await knowledge.setCollectionMembership('b', true);

			expect(addCollectionMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', 'b');
			expect(usedIds(knowledge)).toEqual(['a', 'b']);
		});

		it('puts the collection back and reports the error when a remove fails', async () => {
			removeCollectionMock.mockRejectedValue(new Error('nope'));
			const { knowledge } = setup();
			await knowledge.fetchAgentCollections();

			await knowledge.setCollectionMembership('a', false);

			expect(usedIds(knowledge)).toEqual(['a']);
			expect(showErrorSpy).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.builder.collections.removeError',
			);
		});

		it('ignores a second request for a collection while its first request runs', async () => {
			const add = createDeferredPromise<{ success: boolean }>();
			addCollectionMock.mockReturnValue(add.promise);
			const { knowledge } = setup();
			await knowledge.fetchAgentCollections();

			const first = knowledge.setCollectionMembership('b', true);
			await knowledge.setCollectionMembership('b', false);
			add.resolve({ success: true });
			await first;

			expect(removeCollectionMock).not.toHaveBeenCalled();
		});

		it('drops a list read that overlaps a request, and reads the list again after it', async () => {
			const remove = createDeferredPromise<{ success: boolean }>();
			removeCollectionMock.mockReturnValue(remove.promise);
			const { knowledge } = setup();
			await knowledge.fetchAgentCollections();

			const removing = knowledge.setCollectionMembership('a', false);
			// The server still has the collection while the remove runs.
			await knowledge.fetchAgentCollections();
			expect(usedIds(knowledge)).toEqual([]);

			remove.resolve({ success: true });
			await removing;
			await vi.waitFor(() => expect(listCollectionsMock).toHaveBeenCalledTimes(3));
			expect(usedIds(knowledge)).toEqual(['a']);
		});

		it('shows the collections of the new agent after a switch without a reset', async () => {
			const add = createDeferredPromise<{ success: boolean }>();
			addCollectionMock.mockReturnValueOnce(add.promise);
			listCollectionsMock.mockImplementation(async (_context, _projectId, agentId: string) =>
				agentId === 'a2' ? [makeCollection('z', true)] : [makeCollection('a', true)],
			);
			const { knowledge, agentId } = setup();
			await knowledge.fetchAgentCollections();
			const adding = knowledge.setCollectionMembership('b', true);

			agentId.value = 'a2';
			await knowledge.fetchAgentCollections();
			add.reject(new Error('nope'));
			await adding;
			await flushPromises();

			expect(listCollectionsMock).toHaveBeenLastCalledWith(expect.anything(), 'p1', 'a2');
			expect(usedIds(knowledge)).toEqual(['z']);
			expect(showErrorSpy).not.toHaveBeenCalled();
		});

		it('does not read the list again after the user leaves the builder', async () => {
			const add = createDeferredPromise<{ success: boolean }>();
			addCollectionMock.mockReturnValueOnce(add.promise);
			const { knowledge, deps } = setup();
			await knowledge.fetchAgentCollections();
			const adding = knowledge.setCollectionMembership('b', true);

			vi.mocked(deps.isStaleAgentTarget).mockReturnValue(true);
			add.resolve({ success: true });
			await adding;
			await flushPromises();

			expect(listCollectionsMock).toHaveBeenCalledTimes(1);
			expect(showErrorSpy).not.toHaveBeenCalled();
		});

		it('reads neither agent again when a request ends during a switch to a new draft', async () => {
			const add = createDeferredPromise<{ success: boolean }>();
			addCollectionMock.mockReturnValueOnce(add.promise);
			const { knowledge, agentId } = setup();
			await knowledge.fetchAgentCollections();
			const adding = knowledge.setCollectionMembership('b', true);

			// The host is on the draft, but it did not reset or mark the draft as not saved yet.
			agentId.value = 'draft';
			add.resolve({ success: true });
			await adding;
			await flushPromises();

			expect(listCollectionsMock).toHaveBeenCalledTimes(1);
		});

		it('ignores a request from before a reset', async () => {
			const oldRemove = createDeferredPromise<{ success: boolean }>();
			removeCollectionMock.mockReturnValueOnce(oldRemove.promise);
			const { knowledge } = setup();
			await knowledge.fetchAgentCollections();
			const removing = knowledge.setCollectionMembership('a', false);

			knowledge.reset();
			await knowledge.fetchAgentCollections();
			oldRemove.reject(new Error('nope'));
			await removing;

			expect(usedIds(knowledge)).toEqual(['a']);
			expect(showErrorSpy).not.toHaveBeenCalled();
		});

		describe('agent that is not saved yet', () => {
			it('lists the collections of the project, without the agent route', async () => {
				fetchProjectCollectionsMock.mockResolvedValue([makeCollection('z')]);
				const { knowledge } = setup({ isUnsaved: ref(true) });

				await knowledge.fetchAgentCollections();

				expect(fetchProjectCollectionsMock).toHaveBeenCalledWith(expect.anything(), 'p1');
				expect(listCollectionsMock).not.toHaveBeenCalled();
				expect(knowledge.agentCollections.value.map((c) => c.id)).toEqual(['z']);
			});

			it('saves the agent before it adds the first collection, then reads the agent list', async () => {
				fetchProjectCollectionsMock.mockResolvedValue([makeCollection('b')]);
				const save = createDeferredPromise<void>();
				const isUnsaved = ref(true);
				const { knowledge, deps } = setup({ isUnsaved });
				vi.mocked(deps.ensureAgentPersisted).mockImplementation(async () => {
					await save.promise;
				});
				await knowledge.fetchAgentCollections();

				const adding = knowledge.setCollectionMembership('b', true);
				expect(usedIds(knowledge)).toEqual(['b']);
				expect(addCollectionMock).not.toHaveBeenCalled();

				isUnsaved.value = false;
				save.resolve();
				await adding;

				expect(addCollectionMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', 'b');
				await vi.waitFor(() =>
					expect(listCollectionsMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1'),
				);
			});

			it('takes the collection back and reports the error when the agent cannot be saved', async () => {
				fetchProjectCollectionsMock.mockResolvedValue([makeCollection('b')]);
				const { knowledge, deps } = setup({ isUnsaved: ref(true) });
				vi.mocked(deps.ensureAgentPersisted).mockRejectedValue(new Error('nope'));
				await knowledge.fetchAgentCollections();

				await knowledge.setCollectionMembership('b', true);

				expect(usedIds(knowledge)).toEqual([]);
				expect(showErrorSpy).toHaveBeenCalledWith(
					expect.any(Error),
					'agents.builder.collections.addError',
				);
				expect(addCollectionMock).not.toHaveBeenCalled();
			});
		});
	});

	describe('fetchAgentFiles', () => {
		it('loads the files of the agent', async () => {
			const files = [makeAgentFile()];
			listAgentFilesMock.mockResolvedValue(files);
			const { knowledge } = setup();

			await knowledge.fetchAgentFiles();

			expect(listAgentFilesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1');
			expect(knowledge.agentFiles.value).toEqual(files);
			expect(knowledge.agentFilesLoading.value).toBe(false);
		});

		it('does nothing while the knowledge base is disabled', async () => {
			const { knowledge } = setup({ isKnowledgeBaseEnabled: computed(() => false) });

			await knowledge.fetchAgentFiles();

			expect(listAgentFilesMock).not.toHaveBeenCalled();
		});

		it('drops a result that arrives after the user switched agents', async () => {
			const pending = createDeferredPromise<AgentFileDto[]>();
			listAgentFilesMock.mockReturnValue(pending.promise);
			const { knowledge, agentId } = setup();

			const fetching = knowledge.fetchAgentFiles();
			agentId.value = 'a2';
			pending.resolve([makeAgentFile()]);
			await fetching;

			expect(knowledge.agentFiles.value).toEqual([]);
			// The loading state belongs to the agent the user left; the new agent's own fetch owns it now.
			expect(knowledge.agentFilesLoading.value).toBe(true);
		});

		it('reports a failed load', async () => {
			listAgentFilesMock.mockRejectedValue(new Error('boom'));
			const { knowledge } = setup();

			await knowledge.fetchAgentFiles();

			expect(showErrorSpy).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.builder.files.loadError',
			);
			expect(knowledge.agentFilesLoading.value).toBe(false);
		});
	});

	describe('uploadFiles', () => {
		it('ignores an empty selection', async () => {
			const { knowledge, telemetry } = setup();

			await knowledge.uploadFiles([]);

			expect(telemetry.trackStartedFileUpload).not.toHaveBeenCalled();
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('persists the agent, uploads the files and lists the newest first', async () => {
			const older = makeAgentFile({ id: 'older', createdAt: '2026-06-01T10:00:00.000Z' });
			const newer = makeAgentFile({ id: 'newer', createdAt: '2026-06-02T10:00:00.000Z' });
			uploadAgentFilesMock.mockResolvedValue([newer]);
			const { knowledge, deps, telemetry } = setup();
			knowledge.agentFiles.value = [older];
			const files = [makeFile('a.txt'), makeFile('b.txt')];

			await knowledge.uploadFiles(files);

			expect(telemetry.trackStartedFileUpload).toHaveBeenCalledWith(2);
			expect(telemetry.trackRejectedFileUpload).not.toHaveBeenCalled();
			expect(deps.ensureAgentPersisted).toHaveBeenCalledTimes(1);
			expect(uploadAgentFilesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', files);
			expect(knowledge.agentFiles.value.map((file) => file.id)).toEqual(['newer', 'older']);
			expect(knowledge.agentFilesUploading.value).toBe(false);
			expect(showMessageSpy).toHaveBeenCalledWith({
				title: 'agents.builder.files.uploaded',
				type: 'success',
			});
		});

		it('rejects an oversized file with the limit in the message and uploads the rest', async () => {
			const { knowledge, telemetry } = setup();
			const small = makeFile('small.txt');

			await knowledge.uploadFiles([makeFile('big.txt', MAX_AGENT_FILE_SIZE_BYTES + 1), small]);

			expect(baseTextSpy).toHaveBeenCalledWith('agents.builder.files.uploadFileTooLarge.message', {
				interpolate: { name: 'big.txt', size: String(MAX_AGENT_FILE_SIZE_MB) },
			});
			expect(showErrorSpy).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.builder.files.uploadFileTooLarge.title',
			);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 1);
			expect(uploadAgentFilesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', [small]);
		});

		it('rejects a file with a type that is not allowed and uploads the rest', async () => {
			const { knowledge, telemetry } = setup();
			const notes = makeFile('notes.txt');

			await knowledge.uploadFiles([makeFile('setup.exe'), notes]);

			expect(baseTextSpy).toHaveBeenCalledWith('agents.builder.files.uploadFileType.message', {
				interpolate: { name: 'setup.exe' },
			});
			expect(showErrorSpy).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.builder.files.uploadFileType.title',
			);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_type', 1);
			expect(uploadAgentFilesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', [notes]);
		});

		it('reports the files of a wrong type and the oversized files as two rejections', async () => {
			const { knowledge, telemetry } = setup();

			await knowledge.uploadFiles([
				makeFile('a.exe'),
				makeFile('b.exe'),
				makeFile('big.txt', MAX_AGENT_FILE_SIZE_BYTES + 1),
			]);

			expect(showErrorSpy).toHaveBeenCalledTimes(3);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(2);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_type', 2);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 1);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('accepts a file exactly at the size limit', async () => {
			const { knowledge, telemetry } = setup();
			const file = makeFile('exact.txt', MAX_AGENT_FILE_SIZE_BYTES);

			await knowledge.uploadFiles([file]);

			expect(telemetry.trackRejectedFileUpload).not.toHaveBeenCalled();
			expect(uploadAgentFilesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', [file]);
		});

		it('uploads nothing when every file is oversized', async () => {
			const { knowledge, telemetry } = setup();

			await knowledge.uploadFiles([
				makeFile('big-1.txt', MAX_AGENT_FILE_SIZE_BYTES + 1),
				makeFile('big-2.txt', MAX_AGENT_FILE_SIZE_BYTES + 1),
			]);

			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 2);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('rejects too many files with the limit in the message', async () => {
			const { knowledge, telemetry } = setup();
			const files = Array.from({ length: MAX_AGENT_FILES_PER_UPLOAD + 1 }, (_, index) =>
				makeFile(`file-${index}.txt`),
			);

			await knowledge.uploadFiles(files);

			expect(baseTextSpy).toHaveBeenCalledWith('agents.builder.files.uploadTooManyFiles.message', {
				interpolate: { max: String(MAX_AGENT_FILES_PER_UPLOAD) },
			});
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith(
				'too_many_files',
				MAX_AGENT_FILES_PER_UPLOAD + 1,
			);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('reports only the later rejection when oversized files come with too many files', async () => {
			const { knowledge, telemetry } = setup();
			const files = Array.from({ length: MAX_AGENT_FILES_PER_UPLOAD + 1 }, (_, index) =>
				makeFile(`file-${index}.txt`),
			);

			await knowledge.uploadFiles([makeFile('big.txt', MAX_AGENT_FILE_SIZE_BYTES + 1), ...files]);

			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith(
				'too_many_files',
				MAX_AGENT_FILES_PER_UPLOAD + 1,
			);
		});

		it('rejects an upload that would exceed the total size with the limit in the message', async () => {
			const { knowledge, telemetry } = setup();
			knowledge.agentFiles.value = [
				makeAgentFile({ fileSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES - 5 * MB }),
			];

			await knowledge.uploadFiles([makeFile('notes.txt', 10 * MB)]);

			expect(baseTextSpy).toHaveBeenCalledWith('agents.builder.storage.refusal.files', {
				interpolate: {
					limit: `${MAX_AGENT_KNOWLEDGE_BASE_SIZE_GB} GB`,
					needed: '10 MB',
					left: '5 MB',
				},
			});
			expect(showErrorSpy).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.builder.storage.refusal.title',
			);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('total_limit', 1);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('reports a failed upload and clears the uploading state', async () => {
			uploadAgentFilesMock.mockRejectedValue(new Error('boom'));
			const { knowledge } = setup();

			await knowledge.uploadFiles([makeFile('a.txt')]);

			expect(showErrorSpy).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.builder.files.uploadError',
			);
			expect(knowledge.agentFilesUploading.value).toBe(false);
		});

		it('drops an upload result that arrives after the user switched agents', async () => {
			const pending = createDeferredPromise<AgentFileDto[]>();
			uploadAgentFilesMock.mockReturnValue(pending.promise);
			const { knowledge, agentId } = setup();

			const uploading = knowledge.uploadFiles([makeFile('a.txt')]);
			await flushPromises();
			expect(uploadAgentFilesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', [
				expect.any(File),
			]);
			agentId.value = 'a2';
			pending.resolve([makeAgentFile()]);
			await uploading;

			expect(knowledge.agentFiles.value).toEqual([]);
			expect(showMessageSpy).not.toHaveBeenCalled();
			expect(knowledge.agentFilesUploading.value).toBe(true);
		});
	});

	describe('upload limits from the module settings', () => {
		const MB = 1024 * 1024;

		it('rejects a file above a lower configured size limit before the request, with the limit in the message', async () => {
			settingsStoreState.moduleSettings = {
				knowledge: {
					limits: { maxFileSizeBytes: 5 * MB, maxFilesPerUpload: 10, maxTotalSizeBytes: 1536 * MB },
				},
			};
			const { knowledge, telemetry } = setup();

			await knowledge.uploadFiles([makeFile('big.txt', 5 * MB + 1)]);

			expect(baseTextSpy).toHaveBeenCalledWith('agents.builder.files.uploadFileTooLarge.message', {
				interpolate: { name: 'big.txt', size: '5' },
			});
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 1);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('accepts a file above the default size limit when the configured limit is higher', async () => {
			settingsStoreState.moduleSettings = {
				knowledge: {
					limits: {
						maxFileSizeBytes: 50 * MB,
						maxFilesPerUpload: 10,
						maxTotalSizeBytes: 1536 * MB,
					},
				},
			};
			const { knowledge, telemetry } = setup();
			const file = makeFile('big.txt', MAX_AGENT_FILE_SIZE_BYTES + 1);

			await knowledge.uploadFiles([file]);

			expect(telemetry.trackRejectedFileUpload).not.toHaveBeenCalled();
			expect(uploadAgentFilesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', [file]);
		});

		it('rejects more files than a lower configured count limit, with the limit in the message', async () => {
			settingsStoreState.moduleSettings = {
				knowledge: {
					limits: { maxFileSizeBytes: 25 * MB, maxFilesPerUpload: 3, maxTotalSizeBytes: 1536 * MB },
				},
			};
			const { knowledge, telemetry } = setup();

			await knowledge.uploadFiles([
				makeFile('1.txt'),
				makeFile('2.txt'),
				makeFile('3.txt'),
				makeFile('4.txt'),
			]);

			expect(baseTextSpy).toHaveBeenCalledWith('agents.builder.files.uploadTooManyFiles.message', {
				interpolate: { max: '3' },
			});
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('too_many_files', 4);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('rejects a total above a lower configured total limit, with the limit in megabytes', async () => {
			settingsStoreState.moduleSettings = {
				knowledge: {
					limits: { maxFileSizeBytes: 25 * MB, maxFilesPerUpload: 10, maxTotalSizeBytes: 500 * MB },
				},
			};
			const { knowledge, telemetry } = setup();
			knowledge.agentFiles.value = [makeAgentFile({ fileSizeBytes: 495 * MB })];

			await knowledge.uploadFiles([makeFile('notes.txt', 10 * MB)]);

			expect(baseTextSpy).toHaveBeenCalledWith('agents.builder.storage.refusal.files', {
				interpolate: { limit: '500 MB', needed: '10 MB', left: '5 MB' },
			});
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('total_limit', 1);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();
		});

		it('states a configured total limit above one gigabyte in gigabytes', async () => {
			settingsStoreState.moduleSettings = {
				knowledge: {
					limits: {
						maxFileSizeBytes: 25 * MB,
						maxFilesPerUpload: 10,
						maxTotalSizeBytes: 2000 * MB,
					},
				},
			};
			const { knowledge } = setup();
			knowledge.agentFiles.value = [makeAgentFile({ fileSizeBytes: 1995 * MB })];

			await knowledge.uploadFiles([makeFile('notes.txt', 10 * MB)]);

			expect(baseTextSpy).toHaveBeenCalledWith('agents.builder.storage.refusal.files', {
				interpolate: { limit: '1.95 GB', needed: '10 MB', left: '5 MB' },
			});
		});

		it('accepts a total above the default limit when the configured total limit is higher', async () => {
			settingsStoreState.moduleSettings = {
				knowledge: {
					limits: {
						maxFileSizeBytes: 25 * MB,
						maxFilesPerUpload: 10,
						maxTotalSizeBytes: 2000 * MB,
					},
				},
			};
			const { knowledge, telemetry } = setup();
			knowledge.agentFiles.value = [
				makeAgentFile({ fileSizeBytes: MAX_AGENT_KNOWLEDGE_BASE_SIZE_BYTES }),
			];
			const file = makeFile('notes.txt');

			await knowledge.uploadFiles([file]);

			expect(telemetry.trackRejectedFileUpload).not.toHaveBeenCalled();
			expect(uploadAgentFilesMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', [file]);
		});
	});

	describe('deleteFile', () => {
		it('deletes the file after the user confirms', async () => {
			const { knowledge } = setup();
			const file = makeAgentFile();
			knowledge.agentFiles.value = [file, makeAgentFile({ id: 'file-2' })];

			await knowledge.deleteFile(file);

			expect(openAgentConfirmationModalSpy).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'agents.builder.files.deleteModal.title' }),
			);
			expect(deleteAgentFileMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', 'file-1');
			expect(knowledge.agentFiles.value.map(({ id }) => id)).toEqual(['file-2']);
			expect(knowledge.deletingAgentFileId.value).toBeNull();
			expect(showMessageSpy).toHaveBeenCalledWith({
				title: 'agents.builder.files.deleted',
				type: 'success',
			});
		});

		it('keeps the file when the user cancels', async () => {
			openAgentConfirmationModalSpy.mockResolvedValue(MODAL_CANCEL);
			const { knowledge } = setup();
			const file = makeAgentFile();
			knowledge.agentFiles.value = [file];

			await knowledge.deleteFile(file);

			expect(deleteAgentFileMock).not.toHaveBeenCalled();
			expect(knowledge.agentFiles.value).toEqual([file]);
		});

		it('deletes the confirmed file from the old agent when the page opens another agent', async () => {
			const confirmation = Promise.withResolvers<typeof MODAL_CONFIRM>();
			openAgentConfirmationModalSpy.mockReturnValue(confirmation.promise);
			const { knowledge, agentId } = setup();
			const file = makeAgentFile();
			knowledge.agentFiles.value = [file];

			const deleting = knowledge.deleteFile(file);
			agentId.value = 'a2';
			confirmation.resolve(MODAL_CONFIRM);
			await deleting;

			expect(deleteAgentFileMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', 'file-1');
			expect(knowledge.agentFiles.value).toEqual([file]);
		});

		it('ignores a second delete while one is running', async () => {
			const { knowledge } = setup();
			knowledge.deletingAgentFileId.value = 'other';

			await knowledge.deleteFile(makeAgentFile());

			expect(openAgentConfirmationModalSpy).not.toHaveBeenCalled();
		});

		it('reports a failed delete and clears the deleting state', async () => {
			deleteAgentFileMock.mockRejectedValue(new Error('boom'));
			const { knowledge } = setup();
			const file = makeAgentFile();
			knowledge.agentFiles.value = [file];

			await knowledge.deleteFile(file);

			expect(showErrorSpy).toHaveBeenCalledWith(
				expect.any(Error),
				'agents.builder.files.deleteError',
			);
			expect(knowledge.agentFiles.value).toEqual([file]);
			expect(knowledge.deletingAgentFileId.value).toBeNull();
		});
	});

	describe('loadFileContent', () => {
		it('loads the text of a file of the current agent', async () => {
			getAgentFileContentMock.mockResolvedValue({ content: 'Step 1: restart', truncated: false });
			const { knowledge, agentId } = setup();
			agentId.value = 'a2';

			await expect(knowledge.loadFileContent(makeAgentFile())).resolves.toEqual({
				content: 'Step 1: restart',
				truncated: false,
			});
			expect(getAgentFileContentMock).toHaveBeenCalledWith(
				{ baseUrl: 'http://localhost:5678' },
				'p1',
				'a2',
				'file-1',
			);
		});
	});

	describe('warmKnowledgeSandbox', () => {
		it('warms the sandbox once per agent', () => {
			const { knowledge, agentId } = setup();

			knowledge.warmKnowledgeSandbox();
			knowledge.warmKnowledgeSandbox();
			expect(warmSandboxMock).toHaveBeenCalledTimes(1);
			expect(warmSandboxMock).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1');

			agentId.value = 'a2';
			knowledge.warmKnowledgeSandbox();
			knowledge.warmKnowledgeSandbox();

			expect(warmSandboxMock).toHaveBeenCalledTimes(2);
			expect(warmSandboxMock).toHaveBeenLastCalledWith(expect.anything(), 'p1', 'a2');
		});

		it.each([
			['the page is not initialized', { initialized: ref(false) }],
			['the knowledge base is disabled', { isKnowledgeBaseEnabled: computed(() => false) }],
			['no agent is loaded', { agent: ref<AgentResource | null>(null) }],
			['the agent has no row yet', { isUnsaved: ref(true) }],
		] as const)('does nothing when %s', (_, overrides) => {
			const { knowledge } = setup(overrides);

			knowledge.warmKnowledgeSandbox();

			expect(warmSandboxMock).not.toHaveBeenCalled();
		});

		it('warms again after a failed attempt', async () => {
			warmSandboxMock.mockRejectedValueOnce(new Error('boom'));
			const { knowledge } = setup();

			knowledge.warmKnowledgeSandbox();
			await flushPromises();
			knowledge.warmKnowledgeSandbox();

			expect(warmSandboxMock).toHaveBeenCalledTimes(2);
		});

		it('keeps the key when the failure arrives after the user switched agents', async () => {
			const pending = createDeferredPromise<{ accepted: true }>();
			warmSandboxMock.mockReturnValueOnce(pending.promise);
			const { knowledge, agentId } = setup();

			knowledge.warmKnowledgeSandbox();
			agentId.value = 'a2';
			pending.reject(new Error('boom'));
			await flushPromises();
			agentId.value = 'a1';
			knowledge.warmKnowledgeSandbox();

			expect(warmSandboxMock).toHaveBeenCalledTimes(1);
		});
	});

	describe('storage total', () => {
		const limitBytes = 1000;
		function setupWithLimit(overrides: Partial<UseAgentKnowledgeDeps> = {}) {
			settingsStoreState.moduleSettings = {
				knowledge: {
					limits: {
						maxFileSizeBytes: limitBytes,
						maxFilesPerUpload: 10,
						maxTotalSizeBytes: limitBytes,
					},
				},
			} as unknown as FrontendModuleSettings;
			return setup(overrides);
		}
		const withSize = (id: string, totalSizeBytes: number, usedByAgent = true) => ({
			...makeCollection(id, usedByAgent),
			totalSizeBytes,
		});

		it('adds the files and the collections that the agent uses', () => {
			const { knowledge } = setupWithLimit();
			knowledge.agentFiles.value = [makeAgentFile({ fileSizeBytes: 300 })];
			knowledge.agentCollections.value = [withSize('a', 200), withSize('b', 500, false)];

			expect(knowledge.storage.value.ownBytes).toBe(300);
			expect(knowledge.storage.value.collectionsBytes).toBe(200);
			expect(knowledge.storage.value.usedBytes).toBe(500);
			expect(knowledge.storage.value.limitBytes).toBe(limitBytes);
			expect(knowledge.storage.value.availableBytes).toBe(500);
			expect(knowledge.storage.value.state).toBe('ok');
		});

		it('leaves out the collections while collections are off', () => {
			const { knowledge } = setupWithLimit({ isCollectionsEnabled: computed(() => false) });
			knowledge.agentFiles.value = [makeAgentFile({ fileSizeBytes: 300 })];
			knowledge.agentCollections.value = [withSize('a', 900)];

			expect(knowledge.storage.value.usedBytes).toBe(300);
			expect(knowledge.storage.value.state).toBe('ok');
		});

		it('is near at the limit and over one byte above it', () => {
			const { knowledge } = setupWithLimit();
			knowledge.agentFiles.value = [makeAgentFile({ fileSizeBytes: 400 })];

			knowledge.agentCollections.value = [withSize('a', 600)];
			expect(knowledge.storage.value.state).toBe('near');
			expect(knowledge.storage.value.availableBytes).toBe(0);

			knowledge.agentCollections.value = [withSize('a', 601)];
			expect(knowledge.storage.value.state).toBe('over');
			expect(knowledge.storage.value.availableBytes).toBe(0);
		});

		it('follows an upload and a delete of an own file', async () => {
			uploadAgentFilesMock.mockResolvedValue([makeAgentFile({ id: 'new', fileSizeBytes: 200 })]);
			const { knowledge } = setupWithLimit();
			knowledge.agentFiles.value = [makeAgentFile({ id: 'old', fileSizeBytes: 800 })];
			expect(knowledge.storage.value.state).toBe('ok');

			await knowledge.uploadFiles([makeFile('notes.txt', 200)]);
			expect(knowledge.storage.value.usedBytes).toBe(1000);
			expect(knowledge.storage.value.state).toBe('near');

			await knowledge.deleteFile(knowledge.agentFiles.value.find(({ id }) => id === 'old')!);
			expect(knowledge.storage.value.usedBytes).toBe(200);
			expect(knowledge.storage.value.state).toBe('ok');
		});

		it('follows an add and a remove of a collection', async () => {
			listCollectionsMock.mockResolvedValue([withSize('a', 600, false), withSize('b', 500, false)]);
			addCollectionMock.mockResolvedValue({ success: true });
			removeCollectionMock.mockResolvedValue({ success: true });
			const { knowledge } = setupWithLimit();
			await knowledge.fetchAgentCollections();

			listCollectionsMock.mockResolvedValue([withSize('a', 600), withSize('b', 500, false)]);
			await knowledge.setCollectionMembership('a', true);
			expect(knowledge.storage.value.usedBytes).toBe(600);

			listCollectionsMock.mockResolvedValue([withSize('a', 600), withSize('b', 500)]);
			await knowledge.setCollectionMembership('b', true);
			expect(knowledge.storage.value.state).toBe('over');

			listCollectionsMock.mockResolvedValue([withSize('a', 600), withSize('b', 500, false)]);
			await knowledge.setCollectionMembership('b', false);
			expect(knowledge.storage.value.state).toBe('ok');
		});

		it('checks an upload against the total, collections included', async () => {
			const { knowledge } = setupWithLimit();
			knowledge.agentFiles.value = [makeAgentFile({ fileSizeBytes: 100 })];
			knowledge.agentCollections.value = [withSize('a', 800)];

			await knowledge.uploadFiles([makeFile('notes.txt', 101)]);
			expect(uploadAgentFilesMock).not.toHaveBeenCalled();

			await knowledge.uploadFiles([makeFile('notes.txt', 100)]);
			expect(uploadAgentFilesMock).toHaveBeenCalled();
		});
	});

	it('reads the collections once the collections flag turns on after the page loaded', async () => {
		const flag = ref(false);
		setup({ isCollectionsEnabled: computed(() => flag.value) });

		flag.value = true;
		await flushPromises();

		expect(listCollectionsMock).toHaveBeenCalledTimes(1);
	});

	describe('returning to the tab', () => {
		it('reads the files and the collections again, so freed space counts', async () => {
			listAgentFilesMock.mockResolvedValue([makeAgentFile({ fileSizeBytes: 900 })]);
			const { knowledge } = setup();
			await knowledge.fetchAgentFiles();
			await knowledge.fetchAgentCollections();
			const before = knowledge.storage.value.usedBytes;

			listAgentFilesMock.mockResolvedValue([]);
			returnToTab();
			await flushPromises();

			expect(knowledge.agentFiles.value).toEqual([]);
			expect(knowledge.storage.value.usedBytes).toBeLessThan(before);
			expect(listCollectionsMock).toHaveBeenCalledTimes(2);
		});

		it('does not start a second read while one is running', async () => {
			const files = createDeferredPromise<AgentFileDto[]>();
			listAgentFilesMock.mockReturnValue(files.promise);
			const { knowledge } = setup();
			void knowledge.fetchAgentFiles();

			returnToTab();
			await flushPromises();

			expect(listAgentFilesMock).toHaveBeenCalledTimes(1);
			files.resolve([]);
		});

		it('leaves the agent files alone while the agent is not saved yet', async () => {
			const { knowledge } = setup({ isUnsaved: ref(true) });
			fetchProjectCollectionsMock.mockResolvedValue([]);

			returnToTab();
			await flushPromises();

			expect(listAgentFilesMock).not.toHaveBeenCalled();
			expect(fetchProjectCollectionsMock).toHaveBeenCalledTimes(1);
			expect(knowledge.agentFiles.value).toEqual([]);
		});

		it('reads nothing before the agent is loaded', async () => {
			setup({ initialized: ref(false) });

			returnToTab();
			await flushPromises();

			expect(listAgentFilesMock).not.toHaveBeenCalled();
			expect(listCollectionsMock).not.toHaveBeenCalled();
		});
	});

	it('reset clears the files state', () => {
		const { knowledge } = setup();
		knowledge.agentFiles.value = [makeAgentFile()];
		knowledge.agentFilesLoading.value = true;
		knowledge.agentFilesUploading.value = true;
		knowledge.deletingAgentFileId.value = 'file-1';

		knowledge.reset();

		expect(knowledge.agentFiles.value).toEqual([]);
		expect(knowledge.agentFilesLoading.value).toBe(false);
		expect(knowledge.agentFilesUploading.value).toBe(false);
		expect(knowledge.deletingAgentFileId.value).toBeNull();
	});
});
