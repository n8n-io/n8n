/* eslint-disable import-x/no-extraneous-dependencies -- test-only pattern */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ref } from 'vue';
import { flushPromises } from '@vue/test-utils';

const listAgents = vi.fn();

vi.mock('../composables/useAgentApi', () => ({
	listAgents: (...args: unknown[]) => listAgents(...args),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost:5678' } }),
}));

import {
	useProjectAgentsList,
	invalidateProjectAgentsListCache,
	removeProjectAgentFromListCache,
	upsertProjectAgentsListCache,
	__clearProjectAgentsListCacheForTests,
} from '../composables/useProjectAgentsList';

describe('useProjectAgentsList', () => {
	beforeEach(() => {
		__clearProjectAgentsListCacheForTests();
		listAgents.mockReset();
	});

	it('refreshes mounted consumers without clearing their list', async () => {
		listAgents.mockResolvedValueOnce([{ id: 'a1' }]);
		const first = useProjectAgentsList(ref('p1'));
		const second = useProjectAgentsList(ref('p1'));
		await first.ensureLoaded();
		listAgents.mockResolvedValueOnce([{ id: 'a2' }]);

		invalidateProjectAgentsListCache('p1');

		expect(first.list.value).toEqual([{ id: 'a1' }]);
		await flushPromises();
		expect(first.list.value).toEqual([{ id: 'a2' }]);
		expect(second.list.value).toEqual(first.list.value);
	});

	it('ignores a request started before invalidation', async () => {
		let finishOld!: (value: unknown) => void;
		listAgents.mockReturnValueOnce(
			new Promise((resolve) => {
				finishOld = resolve;
			}),
		);
		const { list, ensureLoaded } = useProjectAgentsList(ref('p1'));
		const oldRequest = ensureLoaded();
		listAgents.mockResolvedValueOnce([{ id: 'fresh' }]);

		invalidateProjectAgentsListCache('p1');
		await ensureLoaded();
		finishOld([{ id: 'stale' }]);
		await oldRequest;

		expect(list.value).toEqual([{ id: 'fresh' }]);
		expect(listAgents).toHaveBeenCalledTimes(2);
	});

	it('keeps the last list when a background refresh fails', async () => {
		listAgents.mockResolvedValueOnce([{ id: 'a1' }]);
		const { list, ensureLoaded } = useProjectAgentsList(ref('p1'));
		await ensureLoaded();
		listAgents.mockRejectedValueOnce(new Error('unavailable'));

		invalidateProjectAgentsListCache('p1');
		await flushPromises();

		expect(list.value).toEqual([{ id: 'a1' }]);
	});

	it('fetches on first call and caches on second', async () => {
		listAgents.mockResolvedValueOnce([{ id: 'a1', name: 'Agent One' }]);
		const { ensureLoaded } = useProjectAgentsList(ref('p1'));

		const a = await ensureLoaded();
		const b = await ensureLoaded();
		expect(a).toEqual(b);
		expect(listAgents).toHaveBeenCalledTimes(1);
	});

	it('dedupes simultaneous callers to a single Promise', async () => {
		let resolveIt!: (v: unknown) => void;
		listAgents.mockReturnValueOnce(
			new Promise((resolve) => {
				resolveIt = resolve;
			}),
		);
		const { ensureLoaded } = useProjectAgentsList(ref('p1'));

		const p1 = ensureLoaded();
		const p2 = ensureLoaded();
		resolveIt([{ id: 'a1', name: 'Agent One' }]);
		await Promise.all([p1, p2]);
		expect(listAgents).toHaveBeenCalledTimes(1);
	});

	it('caches per project id', async () => {
		listAgents
			.mockResolvedValueOnce([{ id: 'a1', name: 'P1 agent' }])
			.mockResolvedValueOnce([{ id: 'a2', name: 'P2 agent' }]);

		const projectId = ref('p1');
		const { ensureLoaded } = useProjectAgentsList(projectId);
		await ensureLoaded();

		projectId.value = 'p2';
		await ensureLoaded();

		expect(listAgents).toHaveBeenCalledTimes(2);
		expect(listAgents.mock.calls[0][1]).toBe('p1');
		expect(listAgents.mock.calls[1][1]).toBe('p2');
	});

	it('clears in-flight promise and rethrows on error, so the next call retries', async () => {
		listAgents.mockRejectedValueOnce(new Error('boom'));
		const { ensureLoaded } = useProjectAgentsList(ref('p1'));
		await expect(ensureLoaded()).rejects.toThrow('boom');

		listAgents.mockResolvedValueOnce([{ id: 'a1', name: 'Agent One' }]);
		const next = await ensureLoaded();
		expect(next).toEqual([{ id: 'a1', name: 'Agent One' }]);
	});

	it('reactively upserts cached agents after publish or create', async () => {
		listAgents.mockResolvedValueOnce([{ id: 'a1', name: 'Agent One', activeVersionId: null }]);
		const { list, ensureLoaded } = useProjectAgentsList(ref('p1'));

		await ensureLoaded();
		upsertProjectAgentsListCache('p1', {
			id: 'a1',
			name: 'Agent One',
			activeVersionId: 'version-1',
		} as never);
		upsertProjectAgentsListCache('p1', {
			id: 'a2',
			name: 'Agent Two',
			activeVersionId: null,
		} as never);

		expect(list.value).toEqual([
			{ id: 'a2', name: 'Agent Two', activeVersionId: null },
			{ id: 'a1', name: 'Agent One', activeVersionId: 'version-1' },
		]);
	});

	it('projects a full agent into a list item on upsert', async () => {
		listAgents.mockResolvedValueOnce([{ id: 'a1', name: 'Agent One' }]);
		const { list, ensureLoaded } = useProjectAgentsList(ref('p1'));

		await ensureLoaded();
		upsertProjectAgentsListCache('p1', {
			id: 'a1',
			name: 'Agent One',
			projectId: 'p1',
			project: null,
			availableInMCP: false,
			collectTraces: false,
			isArchived: false,
			versionId: 'v1',
			activeVersionId: null,
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-02T00:00:00.000Z',
			config: {
				name: 'Agent One',
				model: '',
				instructions: '',
				personalisation: {
					icon: 'zap',
					gradient: { from: '#2563EB', to: '#7C3AED', angle: 135, fromStop: 0, toStop: 100 },
				},
			},
			configHash: 'hash-1',
			tools: {},
			activeVersion: null,
			isRunnable: true,
			hasPublishHistory: false,
			hasVersionHistory: false,
			skills: {},
			skillHashes: {},
			outdatedSkillIds: [],
			skillVersions: {},
		});

		expect(list.value).toEqual([
			{
				id: 'a1',
				name: 'Agent One',
				projectId: 'p1',
				project: null,
				availableInMCP: false,
				isArchived: false,
				versionId: 'v1',
				activeVersionId: null,
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-02T00:00:00.000Z',
				personalisation: {
					icon: 'zap',
					gradient: { from: '#2563EB', to: '#7C3AED', angle: 135, fromStop: 0, toStop: 100 },
				},
				hasConfig: true,
				skillVersions: {},
				draftIncludesN8nChat: false,
				publishedIncludesN8nChat: false,
			},
		]);
	});

	it('marks a projected agent whose published version includes n8n Chat', async () => {
		listAgents.mockResolvedValueOnce([{ id: 'a1', name: 'Agent One' }]);
		const { list, ensureLoaded } = useProjectAgentsList(ref('p1'));

		await ensureLoaded();
		upsertProjectAgentsListCache('p1', {
			id: 'a1',
			name: 'Agent One',
			projectId: 'p1',
			project: null,
			availableInMCP: false,
			collectTraces: false,
			isArchived: false,
			versionId: 'v2',
			activeVersionId: 'v2',
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-02T00:00:00.000Z',
			config: { name: 'Agent One', model: '', instructions: '' },
			configHash: 'hash-1',
			tools: {},
			activeVersion: {
				versionId: 'v2',
				integrations: [{ type: 'n8n_chat', credentialId: '' }],
			},
			isRunnable: true,
			hasPublishHistory: true,
			hasVersionHistory: false,
			skills: {},
			skillHashes: {},
			outdatedSkillIds: [],
			skillVersions: {},
		});

		expect(list.value?.[0]).toMatchObject({ publishedIncludesN8nChat: true });
	});

	it('distinguishes draft-only n8n Chat from published Chat', async () => {
		listAgents.mockResolvedValueOnce([{ id: 'a1', name: 'Agent One' }]);
		const { list, ensureLoaded } = useProjectAgentsList(ref('p1'));

		await ensureLoaded();
		upsertProjectAgentsListCache('p1', {
			id: 'a1',
			name: 'Agent One',
			projectId: 'p1',
			project: null,
			availableInMCP: false,
			collectTraces: false,
			isArchived: false,
			versionId: 'v3',
			activeVersionId: 'v2',
			createdAt: '2026-01-01T00:00:00.000Z',
			updatedAt: '2026-01-02T00:00:00.000Z',
			// The draft adds n8n Chat; the published version (v2) has only Slack.
			config: {
				name: 'Agent One',
				model: '',
				instructions: '',
				integrations: [{ type: 'n8n_chat', credentialId: '' }],
			},
			configHash: 'hash-1',
			tools: {},
			activeVersion: {
				versionId: 'v2',
				integrations: [{ type: 'slack', credentialId: 'cred-1' }],
			},
			isRunnable: true,
			hasPublishHistory: true,
			hasVersionHistory: false,
			skills: {},
			skillHashes: {},
			outdatedSkillIds: [],
			skillVersions: {},
		});

		expect(list.value?.[0]).toMatchObject({
			draftIncludesN8nChat: true,
			publishedIncludesN8nChat: false,
		});
	});

	it('reactively removes cached agents after delete', async () => {
		listAgents.mockResolvedValueOnce([
			{ id: 'a1', name: 'Agent One' },
			{ id: 'a2', name: 'Agent Two' },
		]);
		const { list, ensureLoaded } = useProjectAgentsList(ref('p1'));

		await ensureLoaded();
		removeProjectAgentFromListCache('p1', 'a1');

		expect(list.value).toEqual([{ id: 'a2', name: 'Agent Two' }]);
	});
});
