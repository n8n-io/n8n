import type { AgentSessionFile } from '@n8n/api-types';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { flushPromises } from '@vue/test-utils';
import { effectScope, nextTick, ref } from 'vue';

import { useAssistantSessionFiles } from '@/features/ai/instanceAi/composables/useAssistantSessionFiles';

const getSessionFilesMock = vi.hoisted(() => vi.fn());

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest' } }),
}));
vi.mock('@/features/agents/composables/useAgentApi', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/features/agents/composables/useAgentApi')>()),
	getSessionFiles: async (...args: unknown[]) => await getSessionFilesMock(...args),
}));

const file: AgentSessionFile = {
	fileId: 'f-1',
	fileName: 'reports/q1.csv',
	mimeType: 'text/csv',
	sizeBytes: 3,
	source: 'sandbox',
	createdAt: '2026-10-29T10:00:00.000Z',
};

function setup(overrides: { enabled?: boolean; isNewSession?: boolean } = {}) {
	const threadId = ref('t1');
	const enabled = ref(overrides.enabled ?? true);
	const isNewSession = ref(overrides.isNewSession ?? false);
	const isStreaming = ref(false);
	const scope = effectScope();
	const sessionFiles = scope.run(() =>
		useAssistantSessionFiles({ projectId: 'p1', threadId, enabled, isNewSession, isStreaming }),
	)!;
	return { sessionFiles, threadId, enabled, isNewSession, isStreaming, scope };
}

describe('useAssistantSessionFiles', () => {
	beforeEach(() => {
		getSessionFilesMock.mockReset();
		getSessionFilesMock.mockResolvedValue({ files: [file] });
	});

	it('loads the files of the thread from the system agent route', async () => {
		const { sessionFiles } = setup();

		expect(sessionFiles.loading.value).toBe(true);
		await flushPromises();

		expect(getSessionFilesMock).toHaveBeenCalledWith(
			{ baseUrl: '/rest' },
			'p1',
			'assistant',
			't1',
			'system',
		);
		expect(sessionFiles.files.value).toEqual([file]);
		expect(sessionFiles.loading.value).toBe(false);
		expect(sessionFiles.fileHref('f-1')).toBe(
			'/rest/agents/system/assistant/chat/attachments/f-1?threadId=t1',
		);
	});

	it.each([
		{ case: 'the flag is off', enabled: false, isNewSession: false },
		{ case: 'the thread has no messages yet', enabled: true, isNewSession: true },
	])('does not load when $case', async ({ enabled, isNewSession }) => {
		const { sessionFiles } = setup({ enabled, isNewSession });
		await flushPromises();

		expect(getSessionFilesMock).not.toHaveBeenCalled();
		expect(sessionFiles.loading.value).toBe(false);
		expect(sessionFiles.files.value).toEqual([]);
	});

	it('loads when the new thread gets its first message', async () => {
		const { sessionFiles, isNewSession } = setup({ isNewSession: true });
		await flushPromises();

		isNewSession.value = false;
		await flushPromises();

		expect(sessionFiles.files.value).toEqual([file]);
	});

	it('reloads when a turn ends', async () => {
		const { isStreaming } = setup();
		await flushPromises();

		isStreaming.value = true;
		await nextTick();
		isStreaming.value = false;
		await flushPromises();

		expect(getSessionFilesMock).toHaveBeenCalledTimes(2);
	});

	it('shows an error when loading fails', async () => {
		getSessionFilesMock.mockRejectedValueOnce(new Error('network'));
		const { sessionFiles } = setup();
		await flushPromises();

		expect(sessionFiles.error.value).toBe(true);
		expect(sessionFiles.loading.value).toBe(false);
	});

	it('clears the files of the previous thread and ignores its late failure', async () => {
		const { sessionFiles, threadId, isStreaming } = setup();
		await flushPromises();
		expect(sessionFiles.files.value).toEqual([file]);

		const previous = createDeferredPromise<{ files: AgentSessionFile[] }>();
		const next = createDeferredPromise<{ files: AgentSessionFile[] }>();
		getSessionFilesMock.mockReturnValueOnce(previous.promise).mockReturnValueOnce(next.promise);
		isStreaming.value = true;
		await nextTick();
		isStreaming.value = false;
		await nextTick();

		threadId.value = 't2';
		await nextTick();
		expect(sessionFiles.files.value).toEqual([]);

		previous.reject(new Error('network'));
		next.resolve({ files: [file] });
		await flushPromises();

		expect(sessionFiles.error.value).toBe(false);
		expect(sessionFiles.files.value).toEqual([file]);
		expect(getSessionFilesMock).toHaveBeenLastCalledWith(
			{ baseUrl: '/rest' },
			'p1',
			'assistant',
			't2',
			'system',
		);
	});

	it('ignores an older response for the same thread', async () => {
		const older = createDeferredPromise<{ files: AgentSessionFile[] }>();
		getSessionFilesMock.mockReturnValueOnce(older.promise);
		const { sessionFiles, isStreaming } = setup();

		isStreaming.value = true;
		await nextTick();
		isStreaming.value = false;
		await flushPromises();
		expect(sessionFiles.files.value).toEqual([file]);

		older.resolve({ files: [] });
		await flushPromises();

		expect(sessionFiles.files.value).toEqual([file]);
		expect(sessionFiles.loading.value).toBe(false);
	});
});
