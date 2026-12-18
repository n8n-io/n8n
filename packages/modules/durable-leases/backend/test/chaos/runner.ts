import { DataSource } from '@n8n/typeorm';
import { fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import type { ClaimRow, History, LeaseRow, WriteRow } from './checker';
import type { Infra } from './global-setup';
import { profile } from './scenarios';
import { KIND } from './types';
import type { Effect, Setup, Step } from './types';

export interface HeldKey {
	key: string;
	token: number;
}

export interface FaultEvent {
	step: Step;
	/** Database clock, in ms. */
	endedAt: number;
	/** The keys that the hit main held when the step started. */
	heldBefore: HeldKey[];
	/** The id of the write that the main stalled, or `null` when that write did not commit. */
	stalledWrite: number | null;
}

export interface Run {
	history: History;
	events: FaultEvent[];
	recovered: boolean;
	/** The mains that exited after they were ready, without a kill from the runner. */
	crashes: string[];
}

interface Main {
	hostId: string;
	folder: string;
	child: ChildProcess | undefined;
}

const START_TIMEOUT_MS = 60_000;
const STALL_TIMEOUT_MS = 10_000;
const POLL_MS = 500;

const NOW_MS = '(extract(epoch from clock_timestamp()) * 1000)::float8';
const COMMITTED_AT_MS = '(extract(epoch from pg_xact_commit_timestamp(xmin)) * 1000)::float8';

const CLAIM_TRIGGER = `
	CREATE FUNCTION chaos_record_claim() RETURNS trigger AS $$
	BEGIN
		IF NEW."fencingToken" IS DISTINCT FROM OLD."fencingToken" THEN
			INSERT INTO chaos_claim (key, token) VALUES (NEW.key::json->>0, NEW."fencingToken");
		END IF;
		RETURN NEW;
	END $$ LANGUAGE plpgsql;
	CREATE TRIGGER chaos_claim AFTER UPDATE OF "fencingToken" ON lease
		FOR EACH ROW EXECUTE FUNCTION chaos_record_claim();`;

function quoted(values: string[]): string {
	return values.map((value) => `'${value}'`).join(', ');
}

class ScenarioRun {
	private readonly mains: Main[] = [];

	private readonly events: FaultEvent[] = [];

	private readonly folders: string[] = [];

	private readonly crashes: string[] = [];

	private db!: DataSource;

	private readonly databaseName = `chaos_${randomBytes(6).toString('hex')}`;

	constructor(
		private readonly scenario: Setup,
		private readonly infra: Infra,
	) {}

	private folder(): string {
		const folder = mkdtempSync(join(tmpdir(), 'n8n-chaos-main-'));
		this.folders.push(folder);
		return folder;
	}

	private async query<T>(sql: string): Promise<T[]> {
		const rows: T[] = await this.db.query(sql);
		return rows;
	}

	private async now(): Promise<number> {
		const [row] = await this.query<{ now: number }>(`SELECT ${NOW_MS} AS now`);
		return Number(row.now);
	}

	private async postgresAdmin(sql: string): Promise<void> {
		const { host, port, user, password } = this.infra.postgres;
		const admin = new DataSource({
			type: 'postgres',
			host,
			port,
			username: user,
			password,
			database: 'postgres',
		});
		await admin.initialize();
		try {
			await admin.query(sql);
		} finally {
			await admin.destroy();
		}
	}

	private async createDatabase(): Promise<void> {
		const { host, port, user, password, template } = this.infra.postgres;
		await this.postgresAdmin(`CREATE DATABASE ${this.databaseName} TEMPLATE ${template}`);
		this.db = new DataSource({
			type: 'postgres',
			host,
			port,
			username: user,
			password,
			database: this.databaseName,
		});
		await this.db.initialize();

		await this.db.query('CREATE TABLE chaos_key (key varchar(255) PRIMARY KEY)');
		await this.db.query(
			'CREATE TABLE chaos_write (id bigserial PRIMARY KEY, key varchar(255) NOT NULL, token bigint NOT NULL, "storedToken" bigint, "hostId" varchar(255) NOT NULL, "bootId" varchar(255) NOT NULL)',
		);
		await this.db.query(
			'CREATE TABLE chaos_claim (id bigserial PRIMARY KEY, key varchar(255) NOT NULL, token bigint NOT NULL)',
		);
		await this.db.query(CLAIM_TRIGGER);

		const keys = Array.from(
			{ length: this.scenario.keys },
			(_, index) => `key-${String(index).padStart(4, '0')}`,
		);
		await this.db.query(
			`INSERT INTO chaos_key (key) VALUES ${keys.map((key) => `('${key}')`).join(', ')}`,
		);
	}

	private workerEnv(main: Main): NodeJS.ProcessEnv {
		const { host, port, user, password } = this.infra.postgres;
		return {
			PATH: process.env.PATH,
			N8N_USER_FOLDER: main.folder,
			N8N_ENCRYPTION_KEY: 'test_key',
			N8N_LOG_LEVEL: 'silent',
			CHAOS_HOST_ID: main.hostId,
			CHAOS_UNFENCED: this.scenario.fenced ? '0' : '1',
			N8N_LEASES_LEASE_SECONDS: String(profile.leaseSeconds),
			N8N_LEASES_RENEW_SECONDS: String(profile.renewSeconds),
			N8N_LEASES_MARGIN_SECONDS: String(profile.marginSeconds),
			N8N_LEASES_CLAIM_POLL_MS: String(profile.claimPollMs),
			N8N_LEASES_HANDOVER_SECONDS: String(profile.handoverSeconds),
			N8N_LEASES_SYNC_LOCK_SECONDS: String(profile.syncLockSeconds),
			N8N_LEASES_FULL_PASS_SECONDS: String(profile.fullPassSeconds),
			N8N_LEASES_BACKOFF_BASE_SECONDS: String(profile.backoffBaseSeconds),
			N8N_LEASES_BACKOFF_MAX_SECONDS: String(profile.backoffMaxSeconds),
			DB_TYPE: 'postgresdb',
			DB_POSTGRESDB_HOST: host,
			DB_POSTGRESDB_PORT: String(port),
			DB_POSTGRESDB_USER: user,
			DB_POSTGRESDB_PASSWORD: password,
			DB_POSTGRESDB_DATABASE: this.databaseName,
		};
	}

	private async start(main: Main): Promise<void> {
		const child = fork(this.infra.worker, [], {
			env: this.workerEnv(main),
			stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
		});
		main.child = child;
		const outcome = await Promise.race([
			once(child, 'message').then(() => 'ready'),
			once(child, 'exit').then(() => 'exited'),
			sleep(START_TIMEOUT_MS).then(() => 'timed out'),
		]);
		if (outcome !== 'ready') throw new Error(`${main.hostId} ${outcome} before it was ready`);
		child.once('exit', (code, signal) => {
			if (main.child === child) {
				main.child = undefined;
				this.crashes.push(`${main.hostId} exited with ${signal ?? code}`);
			}
		});
	}

	private async kill(main: Main): Promise<void> {
		const { child } = main;
		main.child = undefined;
		if (child && child.exitCode === null && child.signalCode === null) {
			const exited = once(child, 'exit');
			child.kill('SIGKILL');
			await exited;
		}
	}

	private async heldBy(main: Main): Promise<HeldKey[]> {
		const rows = await this.query<HeldKey>(
			`SELECT l.key::json->>0 AS key, l."fencingToken" AS token FROM lease l JOIN lease_session s ON s.id = l."leaseSessionId" WHERE l."leaseKind" = '${KIND}' AND s."hostId" = '${main.hostId}'`,
		);
		return rows.map((row) => ({ key: row.key, token: Number(row.token) }));
	}

	private async busiest(): Promise<Main> {
		const live = this.mains.filter((main) => main.child !== undefined);
		const [row] = await this.query<{ hostId: string }>(
			`SELECT s."hostId" AS "hostId" FROM lease l JOIN lease_session s ON s.id = l."leaseSessionId" WHERE l."leaseKind" = '${KIND}' AND s."hostId" IN (${quoted(live.map((main) => main.hostId))}) GROUP BY s."hostId" ORDER BY count(*) DESC LIMIT 1`,
		);
		const main = this.mains.find((candidate) => candidate.hostId === row?.hostId);
		if (!main) throw new Error('No live main holds a key');
		return main;
	}

	/** The number of wanted keys whose current holder is revoked, absent, or has no write after `writeId`. */
	private async keysNotServed(writeId: number): Promise<number> {
		const [row] = await this.query<{ missing: number }>(
			`SELECT count(*) AS missing FROM chaos_key k WHERE NOT EXISTS (SELECT 1 FROM lease l JOIN chaos_write w ON w.key = l.key::json->>0 AND w.token = l."fencingToken" WHERE l."leaseKind" = '${KIND}' AND l.key::json->>0 = k.key AND l."leaseSessionId" IS NOT NULL AND l."revokedAt" IS NULL AND w.id > ${writeId})`,
		);
		return Number(row.missing);
	}

	private async allServed(writeId: number, timeoutSeconds: number): Promise<boolean> {
		const deadline = Date.now() + timeoutSeconds * 1000;
		let missing = await this.keysNotServed(writeId);
		while (missing > 0 && Date.now() < deadline) {
			await sleep(POLL_MS);
			missing = await this.keysNotServed(writeId);
		}
		return missing === 0;
	}

	private async lastWriteId(): Promise<number> {
		const [row] = await this.query<{ id: number | null }>('SELECT max(id) AS id FROM chaos_write');
		return Number(row.id ?? 0);
	}

	/** Returns once the next fenced write of the main waits between `isHeld` and its insert. */
	private async stallWrite(main: Main): Promise<void> {
		const { child } = main;
		if (!child) throw new Error(`${main.hostId} is not running`);
		const stalled = once(child, 'message').then(() => 'stalled');
		child.send('stall');
		const outcome = await Promise.race([
			stalled,
			sleep(STALL_TIMEOUT_MS, 'timed out', { ref: false }),
		]);
		if (outcome !== 'stalled') throw new Error(`${main.hostId} did not stall a write`);
	}

	/** Returns the id of the stalled write once the main reports it, or `null` when it did not commit. */
	private async stalledWrite(main: Main): Promise<number | null> {
		const { child } = main;
		if (!child) throw new Error(`${main.hostId} is not running`);
		const outcome = await Promise.race([
			once(child, 'message').then(([message]) => message as { stalledWrite: number | null }),
			sleep(STALL_TIMEOUT_MS, undefined, { ref: false }),
		]);
		if (!outcome) throw new Error(`${main.hostId} did not report its stalled write`);
		return outcome.stalledWrite;
	}

	private async play(step: Step): Promise<void> {
		if (step.do === 'freeze') await this.freeze(step);
	}

	private async freeze(step: Extract<Step, { do: 'freeze' }>): Promise<void> {
		const main = await this.busiest();
		const heldBefore = await this.heldBy(main);
		await this.stallWrite(main);
		main.child?.kill('SIGSTOP');
		await sleep(step.seconds * 1000);
		const endedAt = await this.now();
		const stalledWrite = this.stalledWrite(main);
		main.child?.kill('SIGCONT');
		main.child?.send('continue');
		this.events.push({ step, endedAt, heldBefore, stalledWrite: await stalledWrite });
	}

	private async history(): Promise<History> {
		const writes = await this.query<WriteRow>(
			`SELECT id, key, token, "storedToken", "hostId", "bootId", ${COMMITTED_AT_MS} AS "committedAt" FROM chaos_write ORDER BY id`,
		);
		const claims = await this.query<ClaimRow>(
			`SELECT key, token, ${COMMITTED_AT_MS} AS "committedAt" FROM chaos_claim ORDER BY id`,
		);
		const leases = await this.query<LeaseRow>(
			`SELECT key::json->>0 AS key, "fencingToken" FROM lease WHERE "leaseKind" = '${KIND}'`,
		);
		const [kind] = await this.query<{ counter: number }>(
			`SELECT "fencingTokenCounter" AS counter FROM lease_kind WHERE kind = '${KIND}'`,
		);
		return {
			writes: writes.map((row) => ({
				...row,
				id: Number(row.id),
				token: Number(row.token),
				storedToken: row.storedToken === null ? null : Number(row.storedToken),
			})),
			claims: claims.map((row) => ({ ...row, token: Number(row.token) })),
			leases: leases.map((row) => ({ key: row.key, fencingToken: Number(row.fencingToken) })),
			counter: Number(kind?.counter ?? 0),
		};
	}

	private async cleanUp(): Promise<void> {
		await Promise.all(this.mains.map(async (main) => await this.kill(main)));
		if (this.db?.isInitialized) await this.db.destroy();
		await this.postgresAdmin(`DROP DATABASE IF EXISTS ${this.databaseName} WITH (FORCE)`);
		for (const folder of this.folders) rmSync(folder, { recursive: true, force: true });
	}

	async run(): Promise<Run> {
		try {
			await this.createDatabase();
			for (let index = 0; index < this.scenario.mains; index++) {
				this.mains.push({ hostId: `main-${index}`, folder: this.folder(), child: undefined });
			}
			await Promise.all(this.mains.map(async (main) => await this.start(main)));
			const warm = await this.allServed(0, START_TIMEOUT_MS / 1000);
			if (!warm) throw new Error('The mains did not claim and write every key');

			const startedAt = Date.now();
			for (const step of this.scenario.steps) {
				await sleep(Math.max(0, startedAt + step.at * 1000 - Date.now()));
				await this.play(step);
			}

			const writeId = await this.lastWriteId();
			const recovered = await this.allServed(writeId, profile.settleSeconds);
			await Promise.all(this.mains.map(async (main) => await this.kill(main)));
			const history = await this.history();
			return { history, events: this.events, recovered, crashes: this.crashes };
		} finally {
			await this.cleanUp();
		}
	}
}

export async function runScenario(scenario: Setup, infra: Infra): Promise<Run> {
	const run = new ScenarioRun(scenario, infra);
	return await run.run();
}

/** Why the fault of the scenario had no effect, or `undefined` when it had one. */
export function missingEffect(effect: Effect, { history, events }: Run): string | undefined {
	const held = events.flatMap((event) => event.heldBefore);
	let missing: string | undefined;

	if (effect === 'takeover-before-thaw') {
		const late = events.flatMap((event) =>
			event.heldBefore.filter(
				(key) =>
					!history.claims.some(
						(claim) =>
							claim.key === key.key && claim.token > key.token && claim.committedAt < event.endedAt,
					),
			),
		);
		if (held.length === 0 || late.length > 0) {
			missing = `${late.length} of ${held.length} keys had no new holder before the thaw`;
		}
	}
	return missing;
}
