import { Logger } from '@n8n/backend-common';
import { DatabaseConfig, LeasesConfig } from '@n8n/config';
import {
	BaseRepository,
	DbConnection,
	Lease as LeaseEntity,
	LeaseKindRepository,
	LeaseRepository,
	LeaseSessionRepository,
	TransactionRunner,
} from '@n8n/db';
import type { OperationContext } from '@n8n/db';
import { Container } from '@n8n/di';
import type { Lease, LeaseSpec, LeaseSpecPage } from '@n8n/leases';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { KIND } from './types';
import type { WorkerCommand } from './types';
import { DatabaseLeaseProvider } from '../../src/database-lease-provider';
import { systemClock } from '../../src/lease-session-manager';

const WRITE_INTERVAL_MS = 100;

class ChaosTable extends BaseRepository<LeaseEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(LeaseEntity, dataSource.manager, transactionRunner);
	}
}

interface KeyRow {
	key: string;
	version: number;
}

function specOf(row: KeyRow): LeaseSpec {
	return { key: row.key, data: { version: Number(row.version) } };
}

async function main(): Promise<void> {
	const hostId = process.env.CHAOS_HOST_ID ?? '';
	const bootId = randomUUID();
	const unfenced = process.env.CHAOS_UNFENCED === '1';
	const isPostgres = Container.get(DatabaseConfig).type === 'postgresdb';
	const param = (index: number): string => (isPostgres ? `$${index}` : '?');

	const dbConnection = Container.get(DbConnection);
	await dbConnection.init();
	const txRunner = Container.get(TransactionRunner);
	const table = new ChaosTable(Container.get(DataSource), txRunner);

	const provider = new DatabaseLeaseProvider({
		config: Container.get(LeasesConfig),
		kinds: Container.get(LeaseKindRepository),
		sessions: Container.get(LeaseSessionRepository),
		leases: Container.get(LeaseRepository),
		txRunner,
		hostId,
		bootId,
		clock: systemClock,
		logger: Container.get(Logger),
	});

	provider.registerSource(KIND, {
		async listDesired(keys: readonly string[]): Promise<LeaseSpec[]> {
			const placeholders = keys.map((_, index) => param(index + 1)).join(', ');
			const rows: KeyRow[] = await table.manager.query(
				`SELECT key, version FROM chaos_key WHERE key IN (${placeholders})`,
				[...keys],
			);
			return rows.map(specOf);
		},
		async pageDesired(cursor: string | undefined, limit: number): Promise<LeaseSpecPage> {
			const rows: KeyRow[] = await table.manager.query(
				`SELECT key, version FROM chaos_key WHERE key > ${param(1)} ORDER BY key LIMIT ${limit}`,
				[cursor ?? ''],
			);
			return {
				specs: rows.map(specOf),
				nextCursor: rows.length === limit ? rows[rows.length - 1].key : undefined,
			};
		},
	});

	async function writeFenced(
		lease: Lease<OperationContext>,
		ctx: OperationContext,
	): Promise<boolean> {
		let held = true;
		if (!unfenced) held = await lease.isHeld(ctx);
		if (held) {
			await table
				.managerFor(ctx)
				.query(
					`INSERT INTO chaos_write (key, token, "storedToken", "hostId", "bootId") VALUES (${param(1)}, ${param(2)}, (SELECT "fencingToken" FROM lease WHERE "leaseKind" = '${KIND}' AND key = ${param(3)}), ${param(4)}, ${param(5)})`,
					[lease.key, lease.fencingToken, lease.key, hostId, bootId],
				);
		}
		return held;
	}

	await provider.registerHolder(
		KIND,
		{ startTimeoutSeconds: 30, maxFailedStarts: null },
		async (lease) => {
			await lease.ready();
			let held = true;
			while (held && (unfenced || !lease.signal.aborted)) {
				held = await txRunner.run({}, async (ctx) => await writeFenced(lease, ctx));
				await sleep(WRITE_INTERVAL_MS);
			}
		},
	);

	process.on('message', (command: WorkerCommand) => {
		if (command.do === 'sync') {
			void provider.sync(KIND, command.keys).then(
				() => process.send?.({ synced: true }),
				() => process.send?.({ synced: false }),
			);
		} else {
			void txRunner
				.run({}, async (ctx) => {
					await table.managerFor(ctx).query('UPDATE chaos_key SET version = version');
					await sleep(command.seconds * 1000);
				})
				.catch(() => {});
		}
	});
	// The runner is gone, so no one else stops this process.
	process.on('disconnect', () => process.exit(0));
	process.send?.('ready');
}

void main().catch((error) => {
	console.error(error);
	process.exit(1);
});
