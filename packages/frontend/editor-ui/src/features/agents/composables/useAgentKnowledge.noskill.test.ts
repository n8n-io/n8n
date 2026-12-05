import { computed, ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentFileDto } from '@n8n/api-types';
import { MAX_AGENT_FILE_SIZE_BYTES } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { MODAL_CANCEL, MODAL_CONFIRM } from '@/app/constants';

import { useAgentKnowledge, type UseAgentKnowledgeDeps } from './useAgentKnowledge';
import {
	deleteAgentFile,
	listAgentFiles,
	uploadAgentFiles,
	warmAgentKnowledgeSandbox,
} from './useKnowledgeApi';
import type { AgentResource } from '../types';

vi.mock('./useKnowledgeApi', () => ({
	listAgentFiles: vi.fn(),
	uploadAgentFiles: vi.fn(),
	deleteAgentFile: vi.fn(),
	warmAgentKnowledgeSandbox: vi.fn(),
}));

const showError = vi.fn();
const showMessage = vi.fn();
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showMessage }),
}));

const openAgentConfirmationModal = vi.fn();
vi.mock('./useAgentConfirmationModal', () => ({
	useAgentConfirmationModal: () => ({ openAgentConfirmationModal }),
}));

const mockedList = vi.mocked(listAgentFiles);
const mockedUpload = vi.mocked(uploadAgentFiles);
const mockedDelete = vi.mocked(deleteAgentFile);
const mockedWarm = vi.mocked(warmAgentKnowledgeSandbox);

function makeFileDto(overrides: Partial<AgentFileDto> = {}): AgentFileDto {
	return {
		id: 'f1',
		agentId: 'a1',
		fileName: 'notes.md',
		mimeType: 'text/markdown',
		fileSizeBytes: 10,
		createdAt: '2026-01-01T00:00:00.000Z',
		...overrides,
	};
}

function makeFile(name: string, size: number): File {
	const file = new File(['x'], name);
	Object.defineProperty(file, 'size', { value: size });
	return file;
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function setup(overrides: Partial<UseAgentKnowledgeDeps> = {}) {
	const projectId = ref('p1');
	const agentId = ref('a1');
	const knowledgeEnabled = ref(true);
	const deps: UseAgentKnowledgeDeps = {
		projectId,
		agentId,
		agent: ref({ id: 'a1' } as AgentResource),
		initialized: ref(true),
		isUnsaved: ref(false),
		isKnowledgeBaseEnabled: computed(() => knowledgeEnabled.value),
		isStaleAgentTarget: (p, a) => p !== projectId.value || a !== agentId.value,
		ensureAgentPersisted: vi.fn(async () => {}),
		telemetry: {
			trackStartedFileUpload: vi.fn(),
			trackRejectedFileUpload: vi.fn(),
		},
		...overrides,
	};
	return { deps, projectId, agentId, knowledgeEnabled, knowledge: useAgentKnowledge(deps) };
}

function setLimits(limits: {
	maxFileSizeBytes: number;
	maxFilesPerUpload: number;
	maxTotalSizeBytes: number;
}) {
	useSettingsStore().moduleSettings = { knowledge: { limits } };
}

describe('useAgentKnowledge', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia({ stubActions: false }));
		vi.clearAllMocks();
	});

	describe('uploadLimits', () => {
		it('falls back to the default limits when the settings carry no knowledge entry', () => {
			const { knowledge } = setup();
			expect(knowledge.uploadLimits.value.maxFileSizeBytes).toBe(MAX_AGENT_FILE_SIZE_BYTES);
		});

		it('uses the limits from the module settings', () => {
			const { knowledge } = setup();
			setLimits({ maxFileSizeBytes: 1, maxFilesPerUpload: 2, maxTotalSizeBytes: 3 });
			expect(knowledge.uploadLimits.value).toEqual({
				maxFileSizeBytes: 1,
				maxFilesPerUpload: 2,
				maxTotalSizeBytes: 3,
			});
		});
	});

	describe('fetchAgentFiles', () => {
		it('loads the files of the current agent', async () => {
			const files = [makeFileDto()];
			mockedList.mockResolvedValue(files);
			const { knowledge } = setup();

			await knowledge.fetchAgentFiles();

			expect(mockedList).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1');
			expect(knowledge.agentFiles.value).toEqual(files);
			expect(knowledge.agentFilesLoading.value).toBe(false);
		});

		it('does nothing when the knowledge base is disabled', async () => {
			const { knowledge, knowledgeEnabled } = setup();
			knowledgeEnabled.value = false;

			await knowledge.fetchAgentFiles();

			expect(mockedList).not.toHaveBeenCalled();
		});

		it('ignores the result when the user switched agents during the request', async () => {
			const request = deferred<AgentFileDto[]>();
			mockedList.mockReturnValue(request.promise);
			const { knowledge, agentId } = setup();

			const pending = knowledge.fetchAgentFiles();
			expect(knowledge.agentFilesLoading.value).toBe(true);
			agentId.value = 'a2';
			request.resolve([makeFileDto()]);
			await pending;

			expect(knowledge.agentFiles.value).toEqual([]);
			// The new agent's loading state is not touched by the old request.
			expect(knowledge.agentFilesLoading.value).toBe(true);
		});

		it('shows an error when the request fails', async () => {
			mockedList.mockRejectedValue(new Error('boom'));
			const { knowledge } = setup();

			await knowledge.fetchAgentFiles();

			expect(showError).toHaveBeenCalledTimes(1);
			expect(knowledge.agentFilesLoading.value).toBe(false);
		});
	});

	describe('uploadFiles', () => {
		beforeEach(() => {
			setLimits({ maxFileSizeBytes: 100, maxFilesPerUpload: 2, maxTotalSizeBytes: 250 });
		});

		it('does nothing for an empty selection', async () => {
			const { knowledge, deps } = setup();

			await knowledge.uploadFiles([]);

			expect(deps.telemetry.trackStartedFileUpload).not.toHaveBeenCalled();
			expect(mockedUpload).not.toHaveBeenCalled();
		});

		it('uploads the files, merges them into the list newest first and shows a success toast', async () => {
			const existing = makeFileDto({ id: 'old', createdAt: '2026-01-01T00:00:00.000Z' });
			const replaced = makeFileDto({
				id: 'dup',
				fileName: 'v1',
				createdAt: '2026-01-02T00:00:00.000Z',
			});
			mockedList.mockResolvedValue([existing, replaced]);
			const uploaded = [
				makeFileDto({ id: 'new', createdAt: '2026-01-03T00:00:00.000Z' }),
				makeFileDto({ id: 'dup', fileName: 'v2', createdAt: '2026-01-02T00:00:00.000Z' }),
			];
			mockedUpload.mockResolvedValue(uploaded);
			const { knowledge, deps } = setup();
			await knowledge.fetchAgentFiles();
			const files = [makeFile('a.md', 10)];

			await knowledge.uploadFiles(files);

			expect(deps.telemetry.trackStartedFileUpload).toHaveBeenCalledWith(1);
			expect(deps.ensureAgentPersisted).toHaveBeenCalled();
			expect(mockedUpload).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', files);
			expect(knowledge.agentFiles.value.map((f) => [f.id, f.fileName])).toEqual([
				['new', 'notes.md'],
				['dup', 'v2'],
				['old', 'notes.md'],
			]);
			expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
			expect(knowledge.agentFilesUploading.value).toBe(false);
			expect(deps.telemetry.trackRejectedFileUpload).not.toHaveBeenCalled();
		});

		it('rejects the upload when every file is too large', async () => {
			const { knowledge, deps } = setup();

			await knowledge.uploadFiles([makeFile('big.pdf', 101), makeFile('huge.pdf', 500)]);

			expect(showError).toHaveBeenCalledTimes(1);
			expect(deps.telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 2);
			expect(mockedUpload).not.toHaveBeenCalled();
		});

		it('uploads only the files within the size limit and reports the oversized ones', async () => {
			mockedUpload.mockResolvedValue([]);
			const { knowledge, deps } = setup();
			const small = makeFile('small.md', 50);

			await knowledge.uploadFiles([makeFile('big.pdf', 101), small]);

			expect(mockedUpload).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', [small]);
			expect(deps.telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(deps.telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 1);
			expect(showError).toHaveBeenCalledTimes(1);
		});

		it('rejects the upload when it has too many files', async () => {
			const { knowledge, deps } = setup();

			await knowledge.uploadFiles([makeFile('a', 1), makeFile('b', 1), makeFile('c', 1)]);

			expect(deps.telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(deps.telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('too_many_files', 3);
			expect(showError).toHaveBeenCalledTimes(1);
			expect(mockedUpload).not.toHaveBeenCalled();
		});

		it('reports only one rejection when oversized files come with a later rejection', async () => {
			const { knowledge, deps } = setup();

			await knowledge.uploadFiles([
				makeFile('big', 101),
				makeFile('a', 1),
				makeFile('b', 1),
				makeFile('c', 1),
			]);

			expect(deps.telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(deps.telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('too_many_files', 3);
		});

		it('rejects the upload when the knowledge base would exceed the total limit', async () => {
			mockedList.mockResolvedValue([makeFileDto({ fileSizeBytes: 200 })]);
			const { knowledge, deps } = setup();
			await knowledge.fetchAgentFiles();

			await knowledge.uploadFiles([makeFile('a', 51)]);

			expect(deps.telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('total_limit', 1);
			expect(showError).toHaveBeenCalledTimes(1);
			expect(mockedUpload).not.toHaveBeenCalled();
		});

		it('accepts an upload that reaches the total limit exactly', async () => {
			mockedList.mockResolvedValue([makeFileDto({ fileSizeBytes: 200 })]);
			mockedUpload.mockResolvedValue([]);
			const { knowledge } = setup();
			await knowledge.fetchAgentFiles();

			await knowledge.uploadFiles([makeFile('a', 50)]);

			expect(mockedUpload).toHaveBeenCalled();
		});

		it('shows an error and resets the uploading state when the upload fails', async () => {
			mockedUpload.mockRejectedValue(new Error('boom'));
			const { knowledge } = setup();

			await knowledge.uploadFiles([makeFile('a', 1)]);

			expect(showError).toHaveBeenCalledTimes(1);
			expect(showMessage).not.toHaveBeenCalled();
			expect(knowledge.agentFilesUploading.value).toBe(false);
		});

		it('does not upload when the agent cannot be persisted', async () => {
			const { knowledge } = setup({
				ensureAgentPersisted: vi.fn(async () => {
					throw new Error('save failed');
				}),
			});

			await knowledge.uploadFiles([makeFile('a', 1)]);

			expect(mockedUpload).not.toHaveBeenCalled();
			expect(showError).toHaveBeenCalledTimes(1);
		});

		it('ignores the result when the user switched agents during the upload', async () => {
			const request = deferred<AgentFileDto[]>();
			mockedUpload.mockReturnValue(request.promise);
			const { knowledge, agentId } = setup();

			const pending = knowledge.uploadFiles([makeFile('a', 1)]);
			await vi.waitFor(() => expect(mockedUpload).toHaveBeenCalled());
			expect(knowledge.agentFilesUploading.value).toBe(true);
			agentId.value = 'a2';
			request.resolve([makeFileDto()]);
			await pending;

			expect(knowledge.agentFiles.value).toEqual([]);
			expect(showMessage).not.toHaveBeenCalled();
			expect(knowledge.agentFilesUploading.value).toBe(true);
		});
	});

	describe('deleteFile', () => {
		it('deletes the file after confirmation and removes it from the list', async () => {
			const file = makeFileDto({ id: 'f1' });
			const other = makeFileDto({ id: 'f2' });
			mockedList.mockResolvedValue([file, other]);
			mockedDelete.mockResolvedValue(undefined as never);
			openAgentConfirmationModal.mockResolvedValue(MODAL_CONFIRM);
			const { knowledge } = setup();
			await knowledge.fetchAgentFiles();

			await knowledge.deleteFile(file);

			expect(mockedDelete).toHaveBeenCalledWith(expect.anything(), 'p1', 'a1', 'f1');
			expect(knowledge.agentFiles.value).toEqual([other]);
			expect(showMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
			expect(knowledge.deletingAgentFileId.value).toBeNull();
		});

		it('keeps the file when the user cancels', async () => {
			openAgentConfirmationModal.mockResolvedValue(MODAL_CANCEL);
			const { knowledge } = setup();

			await knowledge.deleteFile(makeFileDto());

			expect(mockedDelete).not.toHaveBeenCalled();
		});

		it('ignores a second delete while one is in progress', async () => {
			const request = deferred<void>();
			mockedDelete.mockReturnValue(request.promise as never);
			openAgentConfirmationModal.mockResolvedValue(MODAL_CONFIRM);
			const { knowledge } = setup();

			const first = knowledge.deleteFile(makeFileDto({ id: 'f1' }));
			await vi.waitFor(() => expect(knowledge.deletingAgentFileId.value).toBe('f1'));
			await knowledge.deleteFile(makeFileDto({ id: 'f2' }));
			request.resolve();
			await first;

			expect(openAgentConfirmationModal).toHaveBeenCalledTimes(1);
			expect(mockedDelete).toHaveBeenCalledTimes(1);
		});

		it('shows an error and keeps the file when the delete fails', async () => {
			const file = makeFileDto();
			mockedList.mockResolvedValue([file]);
			mockedDelete.mockRejectedValue(new Error('boom'));
			openAgentConfirmationModal.mockResolvedValue(MODAL_CONFIRM);
			const { knowledge } = setup();
			await knowledge.fetchAgentFiles();

			await knowledge.deleteFile(file);

			expect(showError).toHaveBeenCalledTimes(1);
			expect(knowledge.agentFiles.value).toEqual([file]);
			expect(knowledge.deletingAgentFileId.value).toBeNull();
		});
	});

	describe('warmKnowledgeSandbox', () => {
		it('warms the sandbox once per agent', () => {
			mockedWarm.mockResolvedValue(undefined as never);
			const { knowledge, agentId } = setup();

			knowledge.warmKnowledgeSandbox();
			knowledge.warmKnowledgeSandbox();
			agentId.value = 'a2';
			knowledge.warmKnowledgeSandbox();

			expect(mockedWarm).toHaveBeenCalledTimes(2);
			expect(mockedWarm).toHaveBeenNthCalledWith(1, expect.anything(), 'p1', 'a1');
			expect(mockedWarm).toHaveBeenNthCalledWith(2, expect.anything(), 'p1', 'a2');
		});

		it.each([
			['the host is not initialized', { initialized: ref(false) }],
			['there is no agent', { agent: ref(null) }],
			['the agent is unsaved', { isUnsaved: ref(true) }],
			['the knowledge base is disabled', { isKnowledgeBaseEnabled: computed(() => false) }],
		])('does nothing when %s', (_, overrides) => {
			const { knowledge } = setup(overrides);

			knowledge.warmKnowledgeSandbox();

			expect(mockedWarm).not.toHaveBeenCalled();
		});

		it('allows a retry after a failed warm-up', async () => {
			mockedWarm.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined as never);
			const { knowledge } = setup();

			knowledge.warmKnowledgeSandbox();
			await vi.waitFor(() => expect(mockedWarm).toHaveBeenCalledTimes(1));
			await Promise.resolve();
			knowledge.warmKnowledgeSandbox();

			expect(mockedWarm).toHaveBeenCalledTimes(2);
		});
	});

	describe('reset', () => {
		it('clears the files state', async () => {
			mockedList.mockResolvedValue([makeFileDto()]);
			const { knowledge } = setup();
			await knowledge.fetchAgentFiles();
			knowledge.agentFilesLoading.value = true;
			knowledge.agentFilesUploading.value = true;
			knowledge.deletingAgentFileId.value = 'f1';

			knowledge.reset();

			expect(knowledge.agentFiles.value).toEqual([]);
			expect(knowledge.agentFilesLoading.value).toBe(false);
			expect(knowledge.agentFilesUploading.value).toBe(false);
			expect(knowledge.deletingAgentFileId.value).toBeNull();
		});
	});
});
