import type { DataSource } from '@n8n/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import postgresVersions from 'n8n-containers/postgres-versions.json';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExecutionMetadataStore } from '../../execution/execution-metadata-store';
import { createMetadataStore } from '../create-stores';
import { createDataSource } from '../data-source';

describe('execution metadata (integration)', () => {
	let container: StartedPostgreSqlContainer;
	let dataSource: DataSource;
	let store: ExecutionMetadataStore;

	beforeAll(async () => {
		container = await new PostgreSqlContainer(postgresVersions.primary).start();
		dataSource = createDataSource(container.getConnectionUri());
		await dataSource.initialize();
		await dataSource.runMigrations();
		store = createMetadataStore(dataSource);
	}, 120_000);

	afterAll(async () => {
		if (dataSource?.isInitialized) await dataSource.destroy();
		if (container) await container.stop();
	});

	beforeEach(async () => {
		await dataSource.query('TRUNCATE workflow_execution CASCADE');
	});

	async function addTaggedExecutions(count: number): Promise<string[]> {
		const rows: Array<{ id: string }> = await dataSource.query(
			`INSERT INTO workflow_execution
				(id, workflow_id, status, mode, graph, workflow, caller_context, response_expectation,
				 exclude_from_pruning)
			 SELECT md5(n::text)::uuid, 'wf-1', 'completed', 'production', '{}', '{}',
				'{"hostMode":"trigger"}', '{"kind":"none"}', true
			 FROM generate_series(1, $1::int) n RETURNING id`,
			[count],
		);
		await dataSource.query(
			`INSERT INTO workflow_execution_metadata (execution_id, scope, key, value)
			 SELECT id, 'host', 'tag', 'removed' FROM workflow_execution`,
		);
		return rows.map(({ id }) => id);
	}

	it('removes a tag from more executions than the bind-parameter limit', async () => {
		await addTaggedExecutions(65_536);

		await expect(store.deleteHostValue('tag', 'removed')).resolves.toBe(65_536);

		const [remaining]: Array<{ count: number }> = await dataSource.query(
			' SELECT count(*)::int AS count FROM workflow_execution WHERE exclude_from_pruning',
		);
		expect(remaining.count).toBe(0);
		await expect(store.countHostValues('tag')).resolves.toEqual([]);
	}, 30_000);

	it('counts only values removed after a concurrent replacement', async () => {
		const [id] = await addTaggedExecutions(1);
		const writer = dataSource.createQueryRunner();
		await writer.connect();
		await writer.startTransaction();
		let deletion: Promise<number> | undefined;
		try {
			await writer.query('SELECT id FROM workflow_execution WHERE id = $1 FOR UPDATE', [id]);
			deletion = store.deleteHostValue('tag', 'removed');
			await vi.waitFor(async () => {
				const [waiting]: Array<{ count: number }> = await dataSource.query(
					`SELECT count(*)::int AS count FROM pg_stat_activity
					 WHERE datname = current_database() AND wait_event_type = 'Lock'`,
				);
				expect(waiting.count).toBe(1);
			});
			await writer.query(
				"UPDATE workflow_execution_metadata SET value = 'kept' WHERE execution_id = $1",
				[id],
			);
			await writer.commitTransaction();

			await expect(deletion).resolves.toBe(0);
			await expect(store.findMetadata([id], 'host')).resolves.toEqual([
				{ executionId: id, key: 'tag', value: 'kept' },
			]);
			const [execution]: Array<{ exclude_from_pruning: boolean }> = await dataSource.query(
				'SELECT exclude_from_pruning FROM workflow_execution WHERE id = $1',
				[id],
			);
			expect(execution.exclude_from_pruning).toBe(true);
		} finally {
			if (writer.isTransactionActive) await writer.rollbackTransaction();
			await writer.release();
			await deletion;
		}
	});
});
