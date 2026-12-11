import type { AgentDbMessage } from '@n8n/agents';

import type { AgentMemoryStorage } from '../index';

function makeMessage(id: string, text: string, createdAt: Date): AgentDbMessage {
	return {
		id,
		role: 'user',
		content: [{ type: 'text', text }],
		createdAt,
	};
}

export interface ConformanceStorageContext {
	storage: AgentMemoryStorage;
	cleanup?: () => Promise<void> | void;
}

export type CreateConformanceStorage = (
	testName: string,
) =>
	| Promise<AgentMemoryStorage | ConformanceStorageContext>
	| AgentMemoryStorage
	| ConformanceStorageContext;

function isContext(
	value: AgentMemoryStorage | ConformanceStorageContext,
): value is ConformanceStorageContext {
	return 'storage' in value;
}

/**
 * Shared conformance suite verifying all 3 memory layers (threads/messages,
 * observational memory, episodic memory) plus Knowledge tab operations.
 * Used for both offline unit/recorded-fixture tests and live database integration tests.
 */
export function runStorageConformanceSuite(name: string, createStorage: CreateConformanceStorage) {
	async function withStorage(
		testName: string,
		fn: (storage: AgentMemoryStorage) => Promise<void>,
	): Promise<void> {
		const created = await createStorage(testName);
		const storage = isContext(created) ? created.storage : created;
		const cleanup = isContext(created) ? created.cleanup : undefined;
		try {
			await fn(storage);
		} finally {
			await cleanup?.();
		}
	}

	describe(`${name} — AgentMemoryStorage conformance`, () => {
		const TEST_THREADS = 'saves, merges metadata on, retrieves, and deletes threads';
		it(TEST_THREADS, async () => {
			await withStorage(TEST_THREADS, async (storage) => {
				const created = await storage.saveThread({
					id: 'thread-1',
					resourceId: 'user-1',
					title: 'First chat',
					metadata: { a: 1 },
				});
				expect(created.id).toBe('thread-1');
				expect(created.resourceId).toBe('user-1');
				expect(created.title).toBe('First chat');
				expect(created.metadata).toEqual({ a: 1 });

				const updated = await storage.saveThread({
					id: 'thread-1',
					resourceId: 'user-other',
					metadata: { b: 2 },
				});
				// resourceId stays immutable; metadata merges.
				expect(updated.resourceId).toBe('user-1');
				expect(updated.title).toBe('First chat');
				expect(updated.metadata).toEqual({ a: 1, b: 2 });

				const fetched = await storage.getThread('thread-1');
				expect(fetched?.metadata).toEqual({ a: 1, b: 2 });

				await storage.deleteThread('thread-1');
				expect(await storage.getThread('thread-1')).toBeNull();
			});
		});

		const TEST_MESSAGES =
			'upserts messages idempotently and supports limit/before/resourceId filtering';
		it(TEST_MESSAGES, async () => {
			await withStorage(TEST_MESSAGES, async (storage) => {
				const t1 = new Date('2026-10-01T10:00:00.000Z');
				const t2 = new Date('2026-10-01T10:01:00.000Z');
				const t3 = new Date('2026-10-01T10:02:00.000Z');

				await storage.saveMessages({
					threadId: 'thread-1',
					resourceId: 'draft-chat:u1',
					messages: [makeMessage('m1', 'hello', t1), makeMessage('m2', 'world', t2)],
				});
				// Re-saving m2 must replace in place, not duplicate.
				await storage.saveMessages({
					threadId: 'thread-1',
					resourceId: 'draft-chat:u1',
					messages: [makeMessage('m2', 'world updated', t2), makeMessage('m3', 'later', t3)],
				});

				const all = await storage.getMessages('thread-1', { resourceId: 'draft-chat:u1' });
				expect(all.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
				expect(all[1]).toMatchObject({ content: [{ type: 'text', text: 'world updated' }] });

				const limited = await storage.getMessages('thread-1', { limit: 2 });
				expect(limited.map((m) => m.id)).toEqual(['m2', 'm3']);

				const before = await storage.getMessages('thread-1', { before: t3 });
				expect(before.map((m) => m.id)).toEqual(['m1', 'm2']);

				// Other user's resourceId sees nothing.
				const otherUser = await storage.getMessages('thread-1', { resourceId: 'draft-chat:u2' });
				expect(otherUser).toEqual([]);

				await storage.deleteMessages(['m2']);
				const afterDelete = await storage.getMessages('thread-1');
				expect(afterDelete.map((m) => m.id)).toEqual(['m1', 'm3']);
			});
		});

		const TEST_OBSERVATIONS =
			'handles observation log batch commit, optimistic CAS, reflection, resume state, and locks';
		it(TEST_OBSERVATIONS, async () => {
			await withStorage(TEST_OBSERVATIONS, async (storage) => {
				const now = new Date('2026-10-01T12:00:00.000Z');
				const cursor1 = {
					observationScopeId: 'thread-obs',
					lastObservedMessageId: 'm1',
					lastObservedAt: now,
					updatedAt: now,
					workingSet: 'plan step 1',
				};

				const commit1 = await storage.commitObservationLogBatch({
					observationScopeId: 'thread-obs',
					expectedCursor: null,
					nextCursor: cursor1,
					entries: [
						{
							marker: 'important',
							text: 'User prefers dark mode',
							parentIndex: null,
							tokenCount: 10,
							createdAt: now,
						},
					],
				});
				expect(commit1).toBe('committed');

				// Stale expectedCursor must be rejected.
				const stale = await storage.commitObservationLogBatch({
					observationScopeId: 'thread-obs',
					expectedCursor: null,
					nextCursor: cursor1,
					entries: [],
				});
				expect(stale).toBe('stale');

				const active = await storage.getActiveObservationLog({ observationScopeId: 'thread-obs' });
				expect(active).toHaveLength(1);
				expect(active[0].text).toBe('User prefers dark mode');

				// Resume state persists on the cursor without breaking cursor.updatedAt.
				await storage.saveResumeState({
					observationScopeId: 'thread-obs',
					resumeFrom: { lastObservedMessageId: 'm1', lastObservedAt: now },
					resumeNotes: 'rendered notes',
					lastRequestTokens: 500,
					lastModelId: 'openai/gpt-5',
				});
				const resume = await storage.getResumeState('thread-obs');
				expect(resume?.resumeNotes).toBe('rendered notes');
				expect(resume?.lastRequestTokens).toBe(500);

				// Reflection merges & supersedes.
				const reflected = await storage.applyObservationLogReflection(
					{ observationScopeId: 'thread-obs' },
					{
						drop: [],
						merge: [
							{
								supersedes: [active[0].id],
								marker: 'critical',
								text: 'Consolidated preference: dark mode',
								tokenCount: 12,
							},
						],
					},
				);
				expect(reflected.supersededIds).toEqual([active[0].id]);
				expect(reflected.inserted).toHaveLength(1);

				const afterReflection = await storage.getActiveObservationLog({
					observationScopeId: 'thread-obs',
				});
				expect(afterReflection.map((e) => e.text)).toEqual(['Consolidated preference: dark mode']);

				// Observation locks enforce mutual exclusion and allow holder refresh.
				const lockA = await storage.acquireObservationLogTaskLock('thread-obs', 'observer', {
					holderId: 'holder-a',
					ttlMs: 30_000,
				});
				expect(lockA).not.toBeNull();
				const lockARefresh = await storage.acquireObservationLogTaskLock('thread-obs', 'observer', {
					holderId: 'holder-a',
					ttlMs: 30_000,
				});
				expect(lockARefresh).not.toBeNull();
				const lockB = await storage.acquireObservationLogTaskLock('thread-obs', 'observer', {
					holderId: 'holder-b',
					ttlMs: 30_000,
				});
				expect(lockB).toBeNull();

				await storage.releaseObservationLogTaskLock(lockA!);
				const lockBAfterRelease = await storage.acquireObservationLogTaskLock(
					'thread-obs',
					'observer',
					{ holderId: 'holder-b', ttlMs: 30_000 },
				);
				expect(lockBAfterRelease).not.toBeNull();
				await storage.releaseObservationLogTaskLock(lockBAfterRelease!);
			});
		});

		const TEST_EPISODIC =
			'handles episodic entries, vector search ranking, candidates, and Knowledge tab CRUD';
		it(TEST_EPISODIC, async () => {
			await withStorage(TEST_EPISODIC, async (storage) => {
				const scope = { resourceId: 'draft-chat:user-1', threadId: 't1' };

				const candidate = await storage.episodic.enqueueCaptureCandidate({
					resourceId: scope.resourceId,
					threadId: 't1',
					sourceMessageId: 'm1',
					runId: 'run-1',
					toolCallId: 'tc-1',
					content: 'User works in Berlin',
					evidenceText: 'I live and work in Berlin',
					kind: 'fact',
				});
				expect(candidate.status).toBe('pending');

				const pending = await storage.episodic.getPendingCaptureCandidates(scope);
				expect(pending).toHaveLength(1);

				const entry1 = await storage.episodic.saveEntryWithSources(
					{
						resourceId: scope.resourceId,
						content: 'User works in Berlin',
						embedding: new Float32Array([1, 0, 0]),
						embeddingModel: 'text-embedding-3-small',
					},
					[
						{
							candidateId: candidate.id,
							threadId: 't1',
							evidenceText: 'I live and work in Berlin',
						},
					],
				);
				expect(entry1).not.toBeNull();

				const entry2 = await storage.episodic.saveEntryWithSources(
					{
						resourceId: scope.resourceId,
						content: 'User likes espresso',
						embedding: new Float32Array([0, 1, 0]),
						embeddingModel: 'text-embedding-3-small',
					},
					[
						{
							observationId: 'obs-1',
							threadId: 't2',
							evidenceText: 'I drink espresso every morning',
						},
					],
				);
				expect(entry2).not.toBeNull();

				// Candidate should now be completed.
				expect(await storage.episodic.getPendingCaptureCandidates(scope)).toHaveLength(0);

				// Vector search ranks Berlin entry first for [1, 0, 0].
				const ranked = await storage.episodic.searchEntries(scope, 'Berlin', {
					queryEmbedding: new Float32Array([1, 0, 0]),
					topK: 2,
				});
				expect(ranked[0].content).toBe('User works in Berlin');

				// Knowledge tab listing, facets, and deletion.
				const listed = await storage.listActiveEpisodicEntries({ limit: 10 });
				expect(listed.total).toBe(2);
				expect(listed.entries).toHaveLength(2);

				const facets = await storage.getEpisodicSourceFacetRows();
				expect(facets).toHaveLength(1);
				expect(facets[0].resourceId).toBe('draft-chat:user-1');

				const deleted = await storage.markEpisodicEntryDeleted(entry1!.id);
				expect(deleted).toBe(true);
				expect((await storage.listActiveEpisodicEntries({ limit: 10 })).total).toBe(1);
			});
		});
	});
}
