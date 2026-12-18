import { Logger } from '@n8n/backend-common';
import { LeasesConfig } from '@n8n/config';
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
import type { Lease, LeaseKey, LeaseSpec, LeaseSpecPage } from '@n8n/leases';
import { DataSource } from '@n8n/typeorm';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

import { KIND } from './types';
import '../lease-kinds';
import { DatabaseLeaseProvider } from '../../src/database-lease-provider';
import { LeaseMetricsSink } from '../../src/lease-metrics-sink';
import { systemClock } from '../../src/lease-session-manager';

const WRITE_INTERVAL_MS = 100;

class ChaosTable extends BaseRepository<LeaseEntity> {
	constructor(dataSource: DataSource, transactionRunner: TransactionRunner) {
		super(LeaseEntity, dataSource.manager, transactionRunner);
	}
}

function specOf({ key }: { key: string }): LeaseSpec<typeof KIND> {
	return { key: { workflowId: key }, data: {} };
}

async function main(): Promise<void> {
	const hostId = process.env.CHAOS_HOST_ID ?? '';
	const bootId = randomUUID();
	const unfenced = process.env.CHAOS_UNFENCED === '1';
	let stallNextWrite = false;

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
		metrics: Container.get(LeaseMetricsSink).resolve(),
	});

	provider.registerSource(KIND, {
		async listDesired(
			keys: ReadonlyArray<LeaseKey<typeof KIND>>,
		): Promise<Array<LeaseSpec<typeof KIND>>> {
			const rows: Array<{ key: string }> = await table.manager.query(
				'SELECT key FROM chaos_key WHERE key = ANY($1)',
				[keys.map((key) => key.workflowId)],
			);
			return rows.map(specOf);
		},
		async pageDesired(
			cursor: string | undefined,
			limit: number,
		): Promise<LeaseSpecPage<typeof KIND>> {
			const rows: Array<{ key: string }> = await table.manager.query(
				`SELECT key FROM chaos_key WHERE key > $1 ORDER BY key LIMIT ${limit}`,
				[cursor ?? ''],
			);
			return {
				specs: rows.map(specOf),
				nextCursor: rows.length === limit ? rows[rows.length - 1].key : undefined,
			};
		},
	});

	async function writeFenced(
		lease: Lease<OperationContext, typeof KIND>,
		ctx: OperationContext,
		write: { stalled: boolean; id: number | null },
	): Promise<boolean> {
		let held = true;
		if (!unfenced) held = await lease.isHeld(ctx);
		if (held && stallNextWrite) {
			stallNextWrite = false;
			write.stalled = true;
			process.send?.('stalled');
			await once(process, 'message');
		}
		if (held) {
			const [row]: Array<{ id: number }> = await table
				.managerFor(ctx)
				.query(
					`INSERT INTO chaos_write (key, token, "storedToken", "hostId", "bootId") VALUES ($1, $2, (SELECT "fencingToken" FROM lease WHERE "leaseKind" = '${KIND}' AND key::json->>0 = $3), $4, $5) RETURNING id`,
					[lease.key.workflowId, lease.fencingToken, lease.key.workflowId, hostId, bootId],
				);
			write.id = row.id;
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
				const write: { stalled: boolean; id: number | null } = { stalled: false, id: null };
				try {
					held = await txRunner.run({}, async (ctx) => await writeFenced(lease, ctx, write));
				} catch (error) {
					write.id = null;
					throw error;
				} finally {
					if (write.stalled) process.send?.({ stalledWrite: write.id });
				}
				await sleep(WRITE_INTERVAL_MS);
			}
		},
	);

	process.on('message', (command: 'stall') => {
		if (command === 'stall') stallNextWrite = true;
	});
	// The runner is gone, so no one else stops this process.
	process.on('disconnect', () => process.exit(0));
	process.send?.('ready');
}

void main().catch((error) => {
	console.error(error);
	process.exit(1);
});
