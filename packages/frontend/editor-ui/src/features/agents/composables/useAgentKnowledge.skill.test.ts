import { createPinia, setActivePinia } from 'pinia';
import { flushPromises } from '@vue/test-utils';
import { computed, ref } from 'vue';
import type { AgentFileDto } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';

import { useAgentKnowledge } from './useAgentKnowledge';
import {
	deleteAgentFile,
	listAgentFiles,
	uploadAgentFiles,
	warmAgentKnowledgeSandbox,
} from './useKnowledgeApi';
import type { AgentResource } from '../types';

const { showError, showMessage, openModalWithData } = vi.hoisted(() => ({
	showError: vi.fn(),
	showMessage: vi.fn(),
	openModalWithData: vi.fn(),
}));

vi.mock('./useKnowledgeApi');
vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError, showMessage }),
}));
vi.mock('@/app/stores/ui.store', () => ({
	useUIStore: () => ({ openModalWithData }),
}));

const MB = 1024 * 1024;

type Deferred<T> = {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function makeFile(name: string, size: number): File {
	const file = new File(['x'], name);
	Object.defineProperty(file, 'size', { value: size });
	return file;
}

function makeDto(id: string, fileSizeBytes: number, createdAt: string): AgentFileDto {
	return {
		id,
		agentId: 'agent-1',
		fileName: `${id}.pdf`,
		mimeType: 'application/pdf',
		fileSizeBytes,
		createdAt,
	};
}

function setup() {
	const projectId = ref('proj-1');
	const agentId = ref('agent-1');
	const knowledgeEnabled = ref(true);
	const initialized = ref(true);
	const isUnsaved = ref(false);
	const agent = ref<AgentResource | null>({ id: 'agent-1' } as AgentResource);
	const ensureAgentPersisted = vi.fn(async () => {});
	const telemetry = { trackStartedFileUpload: vi.fn(), trackRejectedFileUpload: vi.fn() };

	const knowledge = useAgentKnowledge({
		projectId,
		agentId,
		agent,
		initialized,
		isUnsaved,
		isKnowledgeBaseEnabled: computed(() => knowledgeEnabled.value),
		// The host treats a call as stale once the user opened another agent.
		isStaleAgentTarget: (p, a) => p !== projectId.value || a !== agentId.value,
		ensureAgentPersisted,
		telemetry,
	});

	return {
		knowledge,
		projectId,
		agentId,
		knowledgeEnabled,
		initialized,
		isUnsaved,
		agent,
		ensureAgentPersisted,
		telemetry,
	};
}

describe('useAgentKnowledge', () => {
	beforeEach(() => {
		vi.resetAllMocks();
		setActivePinia(createPinia());
		useSettingsStore().moduleSettings = {
			knowledge: {
				limits: { maxFileSizeBytes: 2 * MB, maxFilesPerUpload: 3, maxTotalSizeBytes: 5 * MB },
			},
		};
	});

	it('uses the backend default limits when the settings carry no knowledge entry', () => {
		useSettingsStore().moduleSettings = {};
		const { knowledge } = setup();

		expect(knowledge.uploadLimits.value).toEqual({
			maxFileSizeBytes: 25 * MB,
			maxFilesPerUpload: 10,
			maxTotalSizeBytes: 1.5 * 1024 * MB,
		});
	});

	describe('fetchAgentFiles', () => {
		it('does not request files when the knowledge base is off', async () => {
			const { knowledge, knowledgeEnabled } = setup();
			knowledgeEnabled.value = false;

			await knowledge.fetchAgentFiles();

			expect(listAgentFiles).not.toHaveBeenCalled();
			expect(knowledge.agentFilesLoading.value).toBe(false);
		});

		it('shows the loading state, then stores the files of the current agent', async () => {
			const request = deferred<AgentFileDto[]>();
			vi.mocked(listAgentFiles).mockReturnValue(request.promise);
			const { knowledge } = setup();

			const done = knowledge.fetchAgentFiles();
			expect(knowledge.agentFilesLoading.value).toBe(true);
			expect(listAgentFiles).toHaveBeenCalledWith(expect.any(Object), 'proj-1', 'agent-1');

			request.resolve([makeDto('f1', 10, '2026-01-01T00:00:00Z')]);
			await done;

			expect(knowledge.agentFiles.value.map((f) => f.id)).toEqual(['f1']);
			expect(knowledge.agentFilesLoading.value).toBe(false);
		});

		it('shows an error and stops loading when the request fails', async () => {
			const error = new Error('boom');
			vi.mocked(listAgentFiles).mockRejectedValue(error);
			const { knowledge } = setup();

			await knowledge.fetchAgentFiles();

			expect(showError).toHaveBeenCalledWith(error, 'Could not load files');
			expect(knowledge.agentFiles.value).toEqual([]);
			expect(knowledge.agentFilesLoading.value).toBe(false);
		});

		it('drops the result when the user switched agents before it arrived', async () => {
			const request = deferred<AgentFileDto[]>();
			vi.mocked(listAgentFiles).mockReturnValue(request.promise);
			const { knowledge, agentId } = setup();

			const done = knowledge.fetchAgentFiles();
			agentId.value = 'agent-2';
			request.resolve([makeDto('f1', 10, '2026-01-01T00:00:00Z')]);
			await done;

			expect(knowledge.agentFiles.value).toEqual([]);
			// The loading state now belongs to the new agent's request.
			expect(knowledge.agentFilesLoading.value).toBe(true);
		});
	});

	describe('uploadFiles', () => {
		it('does nothing for an empty selection', async () => {
			const { knowledge, telemetry } = setup();

			await knowledge.uploadFiles([]);

			expect(telemetry.trackStartedFileUpload).not.toHaveBeenCalled();
			expect(uploadAgentFiles).not.toHaveBeenCalled();
		});

		it('rejects an upload where every file is too large', async () => {
			const { knowledge, telemetry } = setup();

			await knowledge.uploadFiles([makeFile('big.pdf', 3 * MB), makeFile('huge.pdf', 4 * MB)]);

			expect(telemetry.trackStartedFileUpload).toHaveBeenCalledWith(2);
			expect(showError).toHaveBeenCalledTimes(1);
			expect(showError).toHaveBeenCalledWith(
				new Error('big.pdf is larger than 2 MB.'),
				'File too large',
			);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 2);
			expect(uploadAgentFiles).not.toHaveBeenCalled();
		});

		it('uploads the files within the size limit and reports the oversized ones', async () => {
			vi.mocked(uploadAgentFiles).mockResolvedValue([
				makeDto('small', 1 * MB, '2026-01-01T00:00:00Z'),
			]);
			const { knowledge, telemetry } = setup();
			const small = makeFile('small.pdf', 1 * MB);

			await knowledge.uploadFiles([makeFile('big.pdf', 3 * MB), small]);

			expect(showError).toHaveBeenCalledWith(
				new Error('big.pdf is larger than 2 MB.'),
				'File too large',
			);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('file_size', 1);
			expect(uploadAgentFiles).toHaveBeenCalledWith(expect.any(Object), 'proj-1', 'agent-1', [
				small,
			]);
			expect(knowledge.agentFiles.value.map((f) => f.id)).toEqual(['small']);
		});

		it('rejects more files than one upload allows', async () => {
			const { knowledge, telemetry } = setup();

			await knowledge.uploadFiles([
				makeFile('a.pdf', 10),
				makeFile('b.pdf', 10),
				makeFile('c.pdf', 10),
				makeFile('d.pdf', 10),
			]);

			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('too_many_files', 4);
			expect(showError).toHaveBeenCalledWith(
				new Error('You can upload up to 3 files at a time. Select fewer files and try again.'),
				'Too many files',
			);
			expect(uploadAgentFiles).not.toHaveBeenCalled();
		});

		it('reports only the file count rejection when oversized files are also in the upload', async () => {
			const { knowledge, telemetry } = setup();

			await knowledge.uploadFiles([
				makeFile('big.pdf', 3 * MB),
				makeFile('a.pdf', 10),
				makeFile('b.pdf', 10),
				makeFile('c.pdf', 10),
				makeFile('d.pdf', 10),
			]);

			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledTimes(1);
			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('too_many_files', 4);
		});

		it('rejects an upload that makes the knowledge base larger than its limit', async () => {
			vi.mocked(listAgentFiles).mockResolvedValue([
				makeDto('existing', 4 * MB, '2026-01-01T00:00:00Z'),
			]);
			const { knowledge, telemetry } = setup();
			await knowledge.fetchAgentFiles();

			await knowledge.uploadFiles([makeFile('a.pdf', 1 * MB), makeFile('b.pdf', 1)]);

			expect(telemetry.trackRejectedFileUpload).toHaveBeenCalledWith('total_limit', 2);
			expect(showError).toHaveBeenCalledWith(
				new Error(
					'These files would make the knowledge base larger than 5 MB. Delete files or upload a smaller selection.',
				),
				'Knowledge base limit reached',
			);
			expect(uploadAgentFiles).not.toHaveBeenCalled();
		});

		it('accepts an upload that fills the knowledge base exactly to its limit', async () => {
			vi.mocked(listAgentFiles).mockResolvedValue([
				makeDto('existing', 4 * MB, '2026-01-01T00:00:00Z'),
			]);
			vi.mocked(uploadAgentFiles).mockResolvedValue([]);
			const { knowledge, telemetry } = setup();
			await knowledge.fetchAgentFiles();

			await knowledge.uploadFiles([makeFile('a.pdf', 1 * MB)]);

			expect(telemetry.trackRejectedFileUpload).not.toHaveBeenCalled();
			expect(uploadAgentFiles).toHaveBeenCalledTimes(1);
		});

		it('saves a draft agent first, then merges the uploaded files newest first', async () => {
			vi.mocked(listAgentFiles).mockResolvedValue([
				makeDto('old', 10, '2026-01-01T00:00:00Z'),
				makeDto('replaced', 10, '2026-01-02T00:00:00Z'),
			]);
			const request = deferred<AgentFileDto[]>();
			vi.mocked(uploadAgentFiles).mockReturnValue(request.promise);
			const { knowledge, ensureAgentPersisted } = setup();
			ensureAgentPersisted.mockImplementation(async () => {
				expect(uploadAgentFiles).not.toHaveBeenCalled();
			});
			await knowledge.fetchAgentFiles();

			const done = knowledge.uploadFiles([makeFile('new.pdf', 10)]);
			expect(knowledge.agentFilesUploading.value).toBe(true);
			await flushPromises();
			expect(ensureAgentPersisted).toHaveBeenCalledTimes(1);

			request.resolve([
				makeDto('replaced', 20, '2026-01-03T00:00:00Z'),
				makeDto('new', 10, '2026-01-04T00:00:00Z'),
			]);
			await done;

			expect(knowledge.agentFiles.value.map((f) => [f.id, f.fileSizeBytes])).toEqual([
				['new', 10],
				['replaced', 20],
				['old', 10],
			]);
			expect(showMessage).toHaveBeenCalledWith({ title: 'File uploaded', type: 'success' });
			expect(knowledge.agentFilesUploading.value).toBe(false);
		});

		it('shows an error and stops uploading when the upload fails', async () => {
			const error = new Error('boom');
			vi.mocked(uploadAgentFiles).mockRejectedValue(error);
			const { knowledge } = setup();

			await knowledge.uploadFiles([makeFile('a.pdf', 10)]);

			expect(showError).toHaveBeenCalledWith(error, 'Could not upload file');
			expect(showMessage).not.toHaveBeenCalled();
			expect(knowledge.agentFiles.value).toEqual([]);
			expect(knowledge.agentFilesUploading.value).toBe(false);
		});

		it('does not add the files to another agent when the user switched agents', async () => {
			const request = deferred<AgentFileDto[]>();
			vi.mocked(uploadAgentFiles).mockReturnValue(request.promise);
			const { knowledge, agentId } = setup();

			const done = knowledge.uploadFiles([makeFile('a.pdf', 10)]);
			await flushPromises();
			agentId.value = 'agent-2';
			request.resolve([makeDto('a', 10, '2026-01-01T00:00:00Z')]);
			await done;

			expect(uploadAgentFiles).toHaveBeenCalledWith(expect.any(Object), 'proj-1', 'agent-1', [
				expect.any(File),
			]);
			expect(knowledge.agentFiles.value).toEqual([]);
			expect(showMessage).not.toHaveBeenCalled();
		});
	});

	describe('deleteFile', () => {
		const file = makeDto('f1', 10, '2026-01-01T00:00:00Z');

		async function setupWithFiles() {
			vi.mocked(listAgentFiles).mockResolvedValue([
				file,
				makeDto('f2', 10, '2026-01-02T00:00:00Z'),
			]);
			const ctx = setup();
			await ctx.knowledge.fetchAgentFiles();
			return ctx;
		}

		function answerModal(action: 'onConfirm' | 'onCancel' | 'onClose') {
			const data = openModalWithData.mock.calls.at(-1)?.[0].data;
			data[action]();
		}

		it('asks for confirmation, then deletes the file and removes it from the list', async () => {
			const request = deferred<void>();
			vi.mocked(deleteAgentFile).mockReturnValue(request.promise);
			const { knowledge } = await setupWithFiles();

			const done = knowledge.deleteFile(file);
			expect(openModalWithData).toHaveBeenCalledWith({
				name: expect.any(String),
				data: expect.objectContaining({
					title: 'Delete f1.pdf?',
					description: "This removes f1.pdf from the agent's knowledge files.",
					confirmButtonText: 'Delete file',
					cancelButtonText: 'Cancel',
				}),
			});
			answerModal('onConfirm');
			await flushPromises();

			expect(knowledge.deletingAgentFileId.value).toBe('f1');
			expect(deleteAgentFile).toHaveBeenCalledWith(expect.any(Object), 'proj-1', 'agent-1', 'f1');

			request.resolve();
			await done;

			expect(knowledge.agentFiles.value.map((f) => f.id)).toEqual(['f2']);
			expect(showMessage).toHaveBeenCalledWith({ title: 'File deleted', type: 'success' });
			expect(knowledge.deletingAgentFileId.value).toBeNull();
		});

		it.each(['onCancel', 'onClose'] as const)(
			'keeps the file when the user answers the modal with %s',
			async (action) => {
				const { knowledge } = await setupWithFiles();

				const done = knowledge.deleteFile(file);
				answerModal(action);
				await done;

				expect(deleteAgentFile).not.toHaveBeenCalled();
				expect(knowledge.agentFiles.value.map((f) => f.id)).toEqual(['f1', 'f2']);
			},
		);

		it('keeps the file and shows an error when the delete fails', async () => {
			const error = new Error('boom');
			vi.mocked(deleteAgentFile).mockRejectedValue(error);
			const { knowledge } = await setupWithFiles();

			const done = knowledge.deleteFile(file);
			answerModal('onConfirm');
			await done;

			expect(showError).toHaveBeenCalledWith(error, 'Could not delete file');
			expect(knowledge.agentFiles.value.map((f) => f.id)).toEqual(['f1', 'f2']);
			expect(knowledge.deletingAgentFileId.value).toBeNull();
		});

		it('ignores a second delete while one is in progress', async () => {
			const request = deferred<void>();
			vi.mocked(deleteAgentFile).mockReturnValue(request.promise);
			const { knowledge } = await setupWithFiles();

			const first = knowledge.deleteFile(file);
			answerModal('onConfirm');
			await flushPromises();
			await knowledge.deleteFile(makeDto('f2', 10, '2026-01-02T00:00:00Z'));

			expect(openModalWithData).toHaveBeenCalledTimes(1);

			request.resolve();
			await first;
			expect(knowledge.agentFiles.value.map((f) => f.id)).toEqual(['f2']);
		});

		it('does not change the list of another agent when the user switched agents', async () => {
			const request = deferred<void>();
			vi.mocked(deleteAgentFile).mockReturnValue(request.promise);
			const { knowledge, agentId } = await setupWithFiles();

			const done = knowledge.deleteFile(file);
			answerModal('onConfirm');
			await flushPromises();
			agentId.value = 'agent-2';
			request.resolve();
			await done;

			expect(knowledge.agentFiles.value.map((f) => f.id)).toEqual(['f1', 'f2']);
			expect(showMessage).not.toHaveBeenCalled();
			expect(knowledge.deletingAgentFileId.value).toBeNull();
		});
	});

	describe('warmKnowledgeSandbox', () => {
		it.each([
			['the host has not loaded the agent', 'initialized'],
			['the knowledge base is off', 'knowledgeEnabled'],
			['no agent is loaded', 'agent'],
			['the agent is an unsaved draft', 'isUnsaved'],
		] as const)('does not warm the sandbox when %s', (_, guard) => {
			const ctx = setup();
			if (guard === 'initialized') ctx.initialized.value = false;
			if (guard === 'knowledgeEnabled') ctx.knowledgeEnabled.value = false;
			if (guard === 'agent') ctx.agent.value = null;
			if (guard === 'isUnsaved') ctx.isUnsaved.value = true;

			ctx.knowledge.warmKnowledgeSandbox();

			expect(warmAgentKnowledgeSandbox).not.toHaveBeenCalled();
		});

		it('warms the sandbox once for each agent', () => {
			vi.mocked(warmAgentKnowledgeSandbox).mockResolvedValue({ accepted: true });
			const { knowledge, agentId } = setup();

			knowledge.warmKnowledgeSandbox();
			knowledge.warmKnowledgeSandbox();
			agentId.value = 'agent-2';
			knowledge.warmKnowledgeSandbox();

			expect(vi.mocked(warmAgentKnowledgeSandbox).mock.calls.map((c) => c.slice(1))).toEqual([
				['proj-1', 'agent-1'],
				['proj-1', 'agent-2'],
			]);
		});

		it('warms the sandbox again after a failed warm-up', async () => {
			vi.mocked(warmAgentKnowledgeSandbox).mockRejectedValueOnce(new Error('boom'));
			vi.mocked(warmAgentKnowledgeSandbox).mockResolvedValue({ accepted: true });
			const { knowledge } = setup();

			knowledge.warmKnowledgeSandbox();
			await flushPromises();
			knowledge.warmKnowledgeSandbox();

			expect(warmAgentKnowledgeSandbox).toHaveBeenCalledTimes(2);
		});

		it('does not clear the warm-up of the new agent when a stale warm-up fails', async () => {
			const request = deferred<{ accepted: true }>();
			vi.mocked(warmAgentKnowledgeSandbox).mockReturnValueOnce(request.promise);
			vi.mocked(warmAgentKnowledgeSandbox).mockResolvedValue({ accepted: true });
			const { knowledge, agentId } = setup();

			knowledge.warmKnowledgeSandbox();
			agentId.value = 'agent-2';
			knowledge.warmKnowledgeSandbox();
			request.reject(new Error('boom'));
			await flushPromises();
			knowledge.warmKnowledgeSandbox();

			expect(warmAgentKnowledgeSandbox).toHaveBeenCalledTimes(2);
		});
	});

	it('reset clears the files state', async () => {
		vi.mocked(listAgentFiles).mockResolvedValue([makeDto('f1', 10, '2026-01-01T00:00:00Z')]);
		vi.mocked(uploadAgentFiles).mockReturnValue(new Promise(() => {}));
		const { knowledge } = setup();
		await knowledge.fetchAgentFiles();
		void knowledge.uploadFiles([makeFile('a.pdf', 10)]);

		knowledge.reset();

		expect(knowledge.agentFiles.value).toEqual([]);
		expect(knowledge.agentFilesUploading.value).toBe(false);
		expect(knowledge.agentFilesLoading.value).toBe(false);
		expect(knowledge.deletingAgentFileId.value).toBeNull();
	});
});
