import type { Logger } from '@n8n/backend-common';
import type { TelemetryProxy } from '@n8n/backend-services';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import type {
	AgentCollectionsSnapshotService,
	CollectionsSnapshot,
} from '../agent-collections-snapshot.service';
import type {
	AgentKnowledgeSnapshot,
	AgentKnowledgeSnapshotService,
} from '../agent-knowledge-snapshot.service';
import { AgentKnowledgeSnapshotTask } from '../agent-knowledge-snapshot.task';

describe('AgentKnowledgeSnapshotTask', () => {
	const snapshot: AgentKnowledgeSnapshot = {
		collections_enabled: true,
		published_agent_count: 4,
		published_with_files_count: 2,
		published_with_vector_stores_count: 2,
		published_with_both_count: 1,
		knowledge_file_count: 3,
		knowledge_total_bytes: 350,
		vector_store_count: 3,
		vector_store_providers: { pinecone: 2, qdrant: 1 },
	};

	const collectionsSnapshot: CollectionsSnapshot = {
		collections_enabled: true,
		agent_count: 1,
		published_agent_count: 1,
		collection_count: 2,
		files_in_collections_count: 3,
		files_per_collection_count_max: 2,
		files_per_collection_count_median: 1.5,
		empty_collection_count: 0,
		collections_with_1_file_count: 1,
		collections_with_2_to_5_files_count: 1,
		collections_with_6_to_20_files_count: 0,
		collections_with_21_to_100_files_count: 0,
		collections_with_101_to_500_files_count: 0,
		collections_with_over_500_files_count: 0,
		total_bytes_in_collections: 30,
		bytes_per_collection_max: 20,
		bytes_per_collection_median: 15,
		agents_per_collection_count_sum: 1,
		agents_per_collection_count_max: 1,
		agents_per_collection_count_median: 0.5,
		collections_on_no_agent_count: 1,
		collections_on_multiple_agents_count: 0,
		collections_on_published_agent_count: 1,
		collections_on_multiple_published_agents_count: 0,
		published_agents_per_collection_count_max: 1,
		published_agents_per_collection_count_median: 0.5,
		agents_with_collections_count: 1,
		agents_with_multiple_collections_count: 0,
		published_agents_with_collections_count: 1,
		collections_per_agent_count_max: 1,
		collections_per_agent_count_median: 1,
		published_agents_with_knowledge_count: 1,
		published_agents_with_over_50_knowledge_items_count: 0,
		agents_with_own_files_count: 0,
		own_files_in_agents_count: 0,
		total_bytes_in_own_files: 0,
		own_files_per_agent_count_max: 0,
		own_files_per_agent_count_median: 0,
		agents_with_own_vector_stores_count: 0,
		own_vector_stores_per_agent_count_max: 0,
	};

	function makeTask() {
		const snapshotService = mock<AgentKnowledgeSnapshotService>();
		const collectionsSnapshotService = mock<AgentCollectionsSnapshotService>();
		const telemetry = mock<TelemetryProxy>();
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		snapshotService.collect.mockResolvedValue(snapshot);
		collectionsSnapshotService.collect.mockResolvedValue(collectionsSnapshot);

		return {
			task: new AgentKnowledgeSnapshotTask(
				snapshotService,
				collectionsSnapshotService,
				telemetry,
				logger,
			),
			snapshotService,
			collectionsSnapshotService,
			telemetry,
			logger,
		};
	}

	const { AGENTS } = TELEMETRY_EVENT;

	it('runs once a day on one main instance, without retries', () => {
		const ONE_DAY_SECONDS = 24 * 60 * 60;
		const ONE_HOUR_SECONDS = 60 * 60;

		const { task } = makeTask();

		expect(task.name).toBe('agent-knowledge-snapshot');
		expect(task.schedule).toEqual({ kind: 'interval', intervalSeconds: ONE_DAY_SECONDS });
		expect(task.target).toEqual(
			expect.objectContaining({
				scope: 'cluster',
				scheduler: { retryOnFailure: false, missedAfterSeconds: ONE_HOUR_SECONDS, catchUp: true },
			}),
		);
	});

	it('sends the snapshot', async () => {
		const { task, snapshotService, telemetry } = makeTask();
		const { signal } = new AbortController();

		await task.run(signal);

		expect(snapshotService.collect).toHaveBeenCalledWith(signal);
		expect(telemetry.track).toHaveBeenNthCalledWith(1, AGENTS.AGENT_KNOWLEDGE_SNAPSHOT, snapshot);
	});

	it('does not send partial counts when the run aborts during the collection', async () => {
		const { task, snapshotService, collectionsSnapshotService, telemetry } = makeTask();
		const abortController = new AbortController();
		snapshotService.collect.mockImplementation(async () => {
			abortController.abort();
			return snapshot;
		});
		collectionsSnapshotService.collect.mockImplementation(async () => collectionsSnapshot);

		await task.run(abortController.signal);

		expect(telemetry.track).not.toHaveBeenCalled();
	});

	it('does not send the existing event when the instance has no published agents', async () => {
		const { task, snapshotService, telemetry } = makeTask();
		snapshotService.collect.mockResolvedValue({
			...snapshot,
			published_agent_count: 0,
			published_with_files_count: 0,
			published_with_vector_stores_count: 0,
			published_with_both_count: 0,
			knowledge_file_count: 0,
			knowledge_total_bytes: 0,
			vector_store_count: 0,
			vector_store_providers: {},
		});

		await task.run(new AbortController().signal);

		expect(telemetry.track).not.toHaveBeenCalledWith(
			AGENTS.AGENT_KNOWLEDGE_SNAPSHOT,
			expect.anything(),
		);
		expect(telemetry.track).toHaveBeenCalledWith(
			AGENTS.KNOWLEDGE_COLLECTIONS_SNAPSHOT,
			expect.anything(),
		);
	});

	describe('collections snapshot event', () => {
		it('sends one event with the snapshot and no snapshot id', async () => {
			const { task, collectionsSnapshotService, telemetry } = makeTask();
			const { signal } = new AbortController();

			await task.run(signal);

			expect(collectionsSnapshotService.collect).toHaveBeenCalledWith(signal);
			expect(telemetry.track).toHaveBeenCalledTimes(2);
			expect(telemetry.track).toHaveBeenNthCalledWith(
				2,
				AGENTS.KNOWLEDGE_COLLECTIONS_SNAPSHOT,
				collectionsSnapshot,
			);
			expect(collectionsSnapshot).not.toHaveProperty('snapshot_id');
		});

		it('sends the event when the instance has no published agents', async () => {
			const { task, snapshotService, telemetry } = makeTask();
			snapshotService.collect.mockResolvedValue({ ...snapshot, published_agent_count: 0 });

			await task.run(new AbortController().signal);

			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(
				AGENTS.KNOWLEDGE_COLLECTIONS_SNAPSHOT,
				collectionsSnapshot,
			);
		});

		it('sends no event when the service returns none', async () => {
			const { task, collectionsSnapshotService, telemetry } = makeTask();
			collectionsSnapshotService.collect.mockResolvedValue(undefined);

			await task.run(new AbortController().signal);

			expect(telemetry.track).not.toHaveBeenCalledWith(
				AGENTS.KNOWLEDGE_COLLECTIONS_SNAPSHOT,
				expect.anything(),
			);
		});

		it('sends no event when the run aborts during the collection', async () => {
			const { task, collectionsSnapshotService, telemetry } = makeTask();
			const abortController = new AbortController();
			collectionsSnapshotService.collect.mockImplementation(async () => {
				abortController.abort();
				return collectionsSnapshot;
			});

			await task.run(abortController.signal);

			expect(telemetry.track).toHaveBeenCalledTimes(1);
			expect(telemetry.track).toHaveBeenCalledWith(AGENTS.AGENT_KNOWLEDGE_SNAPSHOT, snapshot);
		});

		it('skips the collections scan when the run aborts during the first snapshot', async () => {
			const { task, snapshotService, collectionsSnapshotService, telemetry } = makeTask();
			const abortController = new AbortController();
			snapshotService.collect.mockImplementation(async () => {
				abortController.abort();
				return snapshot;
			});

			await task.run(abortController.signal);

			expect(collectionsSnapshotService.collect).not.toHaveBeenCalled();
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('sends the existing event before it collects the collections snapshot', async () => {
			const { task, collectionsSnapshotService, telemetry } = makeTask();
			collectionsSnapshotService.collect.mockRejectedValue(new Error('read failed'));

			await expect(task.run(new AbortController().signal)).rejects.toThrow('read failed');

			expect(telemetry.track).toHaveBeenCalledWith(AGENTS.AGENT_KNOWLEDGE_SNAPSHOT, snapshot);
		});

		it('still sends the event and logs a warning when the knowledge snapshot fails', async () => {
			const { task, snapshotService, telemetry, logger } = makeTask();
			snapshotService.collect.mockRejectedValue(new Error('count failed'));

			await task.run(new AbortController().signal);

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to send the agent knowledge snapshot',
				expect.objectContaining({ error: 'count failed' }),
			);
			expect(telemetry.track).not.toHaveBeenCalledWith(
				AGENTS.AGENT_KNOWLEDGE_SNAPSHOT,
				expect.anything(),
			);
			expect(telemetry.track).toHaveBeenCalledWith(
				AGENTS.KNOWLEDGE_COLLECTIONS_SNAPSHOT,
				collectionsSnapshot,
			);
		});

		it('rejects when the collections snapshot fails', async () => {
			const { task, collectionsSnapshotService, logger } = makeTask();
			collectionsSnapshotService.collect.mockRejectedValue(new Error('read failed'));

			await expect(task.run(new AbortController().signal)).rejects.toThrow('read failed');

			expect(logger.warn).not.toHaveBeenCalled();
		});
	});
});
