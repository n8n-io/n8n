import { DataSource } from '@n8n/typeorm';
import { execFileSync, fork } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { time } from './checker';
import type { ClaimRow, History, LeaseRow, WriteRow } from './checker';
import type { Infra, PostgresTarget } from './global-setup';
import { profile } from './scenarios';
import { KIND } from './types';
import type { Effect, Setup, Step, WorkerCommand } from './types';

export interface HeldKey {
	key: string;
	token: number;
}

export interface FaultEvent {
	step: Step;
	/** Database clock, in ms. */
	startedAt: number;
	endedAt: number;
	/** The keys that the hit mains held when the step started. */
	heldBefore: HeldKey[];
	recreatedKeys: string[];
	/** The session rows that existed when the step started. */
	sessionsBefore: string[];
	/** Whether every session from before the step is still live after it. */
	sessionsKept: boolean;
	/** The number of `sync` commands of the step that a main completed. */
	syncsCompleted: number;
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
const SYNC_TIMEOUT_MS = 60_000;
const POLL_MS = 500;
const CHURN_SIZE = 3;

const NOW_MS = {
	postgres: '(extract(epoch from clock_timestamp()) * 1000)::float8',
	sqlite: "((julianday('now') - 2440587.5) * 86400000.0)",
};

const CLAIM_TRIGGER = {
	postgres: `
		CREATE FUNCTION chaos_record_claim() RETURNS trigger AS $$
		BEGIN
			IF NEW."fencingToken" IS DISTINCT FROM OLD."fencingToken" THEN
				INSERT INTO chaos_claim (key, token, "sessionId")
					VALUES (NEW.key, NEW."fencingToken", NEW."leaseSessionId");
			END IF;
			RETURN NEW;
		END $$ LANGUAGE plpgsql;
		CREATE TRIGGER chaos_claim AFTER UPDATE OF "fencingToken" ON lease
			FOR EACH ROW EXECUTE FUNCTION chaos_record_claim();`,
	sqlite: `
		CREATE TRIGGER chaos_claim AFTER UPDATE OF "fencingToken" ON lease
			WHEN NEW."fencingToken" <> OLD."fencingToken"
		BEGIN
			INSERT INTO chaos_claim (key, token, "sessionId")
				VALUES (NEW.key, NEW."fencingToken", NEW."leaseSessionId");
		END;`,
};

function seededRandom(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
	};
}

function pick<T>(items: T[], count: number, random: () => number): T[] {
	const pool = [...items];
	const picked: T[] = [];
	while (picked.length < count && pool.length > 0) {
		picked.push(...pool.splice(Math.floor(random() * pool.length), 1));
	}
	return picked;
}

function quoted(values: string[]): string {
	return values.map((value) => `'${value}'`).join(', ');
}

class ScenarioRun {
	private readonly dialect: 'postgres' | 'sqlite';

	private readonly mains: Main[] = [];

	private readonly events: FaultEvent[] = [];

	private readonly folders: string[] = [];

	private readonly crashes: string[] = [];

	private removedKeys: string[] = [];

	private readonly recreatedKeys = new Set<string>();

	private db!: DataSource;

	private databaseName = '';

	constructor(
		private readonly scenario: Setup,
		private readonly infra: Infra,
	) {
		this.dialect = scenario.database === 'sqlite' ? 'sqlite' : 'postgres';
	}

	private get postgres(): PostgresTarget {
		const target =
			this.scenario.database === 'postgres-16' ? this.infra.postgres16 : this.infra.postgres;
		if (!target) throw new Error(`No container for ${this.scenario.database}`);
		return target;
	}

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
		const [row] = await this.query<{ now: number }>(`SELECT ${NOW_MS[this.dialect]} AS now`);
		return Number(row.now);
	}

	private async postgresAdmin(sql: string): Promise<void> {
		const { host, port, user, password } = this.postgres;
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
		if (this.dialect === 'postgres') {
			const { host, port, user, password, template } = this.postgres;
			this.databaseName = `chaos_${randomBytes(6).toString('hex')}`;
			await this.postgresAdmin(`CREATE DATABASE ${this.databaseName} TEMPLATE ${template}`);
			this.db = new DataSource({
				type: 'postgres',
				host,
				port,
				username: user,
				password,
				database: this.databaseName,
			});
		} else {
			const settingsFolder = join(this.folder(), '.n8n');
			mkdirSync(settingsFolder);
			const file = join(settingsFolder, 'database.sqlite');
			copyFileSync(this.infra.sqliteTemplate, file);
			this.db = new DataSource({ type: 'sqlite', database: file });
		}
		await this.db.initialize();

		const id = this.dialect === 'postgres' ? 'bigserial' : 'INTEGER';
		const increment = this.dialect === 'postgres' ? '' : 'AUTOINCREMENT';
		const recordedAt = `"recordedAt" float8 NOT NULL DEFAULT (${NOW_MS[this.dialect]})`;
		await this.db.query(
			'CREATE TABLE chaos_key (key varchar(255) PRIMARY KEY, version int NOT NULL DEFAULT 0)',
		);
		await this.db.query(
			`CREATE TABLE chaos_write (id ${id} PRIMARY KEY ${increment}, key varchar(255) NOT NULL, token bigint NOT NULL, "storedToken" bigint, "hostId" varchar(255) NOT NULL, "bootId" varchar(255) NOT NULL, ${recordedAt})`,
		);
		await this.db.query(
			`CREATE TABLE chaos_claim (id ${id} PRIMARY KEY ${increment}, key varchar(255) NOT NULL, token bigint NOT NULL, "sessionId" varchar(255), ${recordedAt})`,
		);
		await this.db.query(CLAIM_TRIGGER[this.dialect]);

		const keys = Array.from(
			{ length: this.scenario.keys },
			(_, index) => `key-${String(index).padStart(4, '0')}`,
		);
		await this.db.query(
			`INSERT INTO chaos_key (key) VALUES ${keys.map((key) => `('${key}')`).join(', ')}`,
		);
	}

	private workerEnv(main: Main): NodeJS.ProcessEnv {
		const database =
			this.dialect === 'postgres'
				? {
						DB_TYPE: 'postgresdb',
						DB_POSTGRESDB_HOST: this.postgres.host,
						DB_POSTGRESDB_PORT: String(this.postgres.port),
						DB_POSTGRESDB_USER: this.postgres.user,
						DB_POSTGRESDB_PASSWORD: this.postgres.password,
						DB_POSTGRESDB_DATABASE: this.databaseName,
						...(this.scenario.postgresPoolSize
							? { DB_POSTGRESDB_POOL_SIZE: String(this.scenario.postgresPoolSize) }
							: {}),
					}
				: { DB_TYPE: 'sqlite' };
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
			...database,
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

	private get live(): Main[] {
		return this.mains.filter((main) => main.child !== undefined);
	}

	private async heldBy(mains: Main[]): Promise<HeldKey[]> {
		const rows = await this.query<HeldKey>(
			`SELECT l.key AS key, l."fencingToken" AS token FROM lease l JOIN lease_session s ON s.id = l."leaseSessionId" WHERE l."leaseKind" = '${KIND}' AND s."hostId" IN (${quoted(mains.map((main) => main.hostId))})`,
		);
		return rows.map((row) => ({ key: row.key, token: Number(row.token) }));
	}

	private async busiest(): Promise<Main> {
		const [row] = await this.query<{ hostId: string }>(
			`SELECT s."hostId" AS "hostId" FROM lease l JOIN lease_session s ON s.id = l."leaseSessionId" WHERE l."leaseKind" = '${KIND}' AND s."hostId" IN (${quoted(this.live.map((main) => main.hostId))}) GROUP BY s."hostId" ORDER BY count(*) DESC LIMIT 1`,
		);
		const main = this.mains.find((candidate) => candidate.hostId === row?.hostId);
		if (!main) throw new Error('No live main holds a key');
		return main;
	}

	/** The number of wanted keys whose current holder is revoked, absent, or has no write after `writeId`. */
	private async keysNotServed(writeId: number): Promise<number> {
		const [row] = await this.query<{ missing: number }>(
			`SELECT count(*) AS missing FROM chaos_key k WHERE NOT EXISTS (SELECT 1 FROM lease l JOIN chaos_write w ON w.key = l.key AND w.token = l."fencingToken" WHERE l."leaseKind" = '${KIND}' AND l.key = k.key AND l."leaseSessionId" IS NOT NULL AND l."revokedAt" IS NULL AND w.id > ${writeId})`,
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

	private async liveSessionIds(): Promise<string[]> {
		const rows = await this.query<{ id: string }>(
			'SELECT id FROM lease_session WHERE "expiresAt" > clock_timestamp()',
		);
		return rows.map((row) => row.id);
	}

	private async sessionIds(): Promise<string[]> {
		const rows = await this.query<{ id: string }>('SELECT id FROM lease_session');
		return rows.map((row) => row.id);
	}

	private send(main: Main, command: WorkerCommand): void {
		main.child?.send(command);
	}

	/** Whether the main completed a sync of `keys`. */
	private async synced(main: Main, keys: string[]): Promise<boolean> {
		const { child } = main;
		let completed = false;
		if (child) {
			const timeout = new AbortController();
			const reply = once(child, 'message').then(
				([message]: Array<{ synced: boolean }>) => message.synced,
			);
			const timedOut = sleep(SYNC_TIMEOUT_MS, false, { signal: timeout.signal }).catch(() => false);
			child.send({ do: 'sync', keys });
			completed = await Promise.race([reply, timedOut]);
			timeout.abort();
		}
		return completed;
	}

	private async churn(seed: number): Promise<{ recreated: string[]; syncsCompleted: number }> {
		const random = seededRandom(seed);
		const rows = await this.query<{ key: string }>('SELECT key FROM chaos_key ORDER BY key');
		// A re-created key stays, so that its claim after the re-creation can be checked.
		const picked = pick(
			rows.map((row) => row.key).filter((key) => !this.recreatedKeys.has(key)),
			CHURN_SIZE * 2,
			random,
		);
		const removed = picked.slice(0, CHURN_SIZE);
		const changed = picked.slice(CHURN_SIZE);
		const added = Array.from({ length: CHURN_SIZE }, (_, index) => `key-new-${seed}-${index}`);
		const recreated = this.removedKeys;
		this.removedKeys = removed;
		for (const key of recreated) this.recreatedKeys.add(key);

		await this.db.query(`DELETE FROM chaos_key WHERE key IN (${quoted(removed)})`);
		await this.db.query(
			`UPDATE chaos_key SET version = version + 1 WHERE key IN (${quoted(changed)})`,
		);
		await this.db.query(
			`INSERT INTO chaos_key (key) VALUES ${[...added, ...recreated].map((key) => `('${key}')`).join(', ')}`,
		);

		const keys = [...removed, ...changed, ...added, ...recreated];
		const syncs = await Promise.all(
			pick(this.live, 2, random).map(async (main) => await this.synced(main, keys)),
		);
		return { recreated, syncsCompleted: syncs.filter(Boolean).length };
	}

	private async play(step: Step): Promise<void> {
		let startedAt = await this.now();
		const sessionsBefore = await this.sessionIds();
		let heldBefore: HeldKey[] = [];
		let recreatedKeys: string[] = [];
		let sessionsKept = true;
		let syncsCompleted = 0;
		let endedAt: number | undefined;

		if (step.do === 'kill') {
			const targets = step.target === 'all' ? this.live : [await this.busiest()];
			heldBefore = await this.heldBy(targets);
			await Promise.all(targets.map(async (main) => await this.kill(main)));
		} else if (step.do === 'restart') {
			const dead = this.mains.filter((main) => main.child === undefined);
			await Promise.all(dead.map(async (main) => await this.start(main)));
		} else if (step.do === 'freeze') {
			const main = await this.busiest();
			heldBefore = await this.heldBy([main]);
			main.child?.kill('SIGSTOP');
			await sleep(step.seconds * 1000);
			endedAt = await this.now();
			main.child?.kill('SIGCONT');
		} else if (step.do === 'pauseDatabase') {
			execFileSync('docker', ['pause', this.postgres.containerId]);
			try {
				await sleep(step.seconds * 1000);
			} finally {
				execFileSync('docker', ['unpause', this.postgres.containerId]);
			}
		} else if (step.do === 'lockTable') {
			const before = await this.liveSessionIds();
			const lock = this.db.createQueryRunner();
			await lock.startTransaction();
			try {
				await lock.query(`LOCK TABLE ${step.table} IN ACCESS EXCLUSIVE MODE`);
				startedAt = await this.now();
				await sleep(step.seconds * 1000);
				endedAt = await this.now();
			} finally {
				await lock.commitTransaction();
				await lock.release();
			}
			const after = await this.liveSessionIds();
			sessionsKept = before.every((id) => after.includes(id));
		} else if (step.do === 'churn') {
			const round = await this.churn(step.seed);
			recreatedKeys = round.recreated;
			syncsCompleted = round.syncsCompleted;
		} else {
			if (step.do === 'longTransaction') {
				this.send(this.live[0], { do: 'longTransaction', seconds: step.seconds });
			}
			await sleep(step.seconds * 1000);
		}

		endedAt ??= await this.now();
		this.events.push({
			step,
			startedAt,
			endedAt,
			heldBefore,
			recreatedKeys,
			sessionsBefore,
			sessionsKept,
			syncsCompleted,
		});
	}

	private async history(): Promise<History> {
		const committedAt =
			this.dialect === 'postgres'
				? '(extract(epoch from pg_xact_commit_timestamp(xmin)) * 1000)::float8'
				: 'NULL';
		const writes = await this.query<WriteRow>(
			`SELECT id, key, token, "storedToken", "hostId", "bootId", "recordedAt", ${committedAt} AS "committedAt" FROM chaos_write ORDER BY id`,
		);
		const claims = await this.query<ClaimRow>(
			`SELECT key, token, "sessionId", "recordedAt", ${committedAt} AS "committedAt" FROM chaos_claim ORDER BY id`,
		);
		const leases = await this.query<LeaseRow & { holder: string | null }>(
			`SELECT key, "fencingToken", "leaseSessionId" AS holder FROM lease WHERE "leaseKind" = '${KIND}'`,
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
				recordedAt: Number(row.recordedAt),
			})),
			claims: claims.map((row) => ({
				...row,
				token: Number(row.token),
				recordedAt: Number(row.recordedAt),
			})),
			leases: leases.map((row) => ({
				key: row.key,
				fencingToken: Number(row.fencingToken),
				held: row.holder !== null,
			})),
			counter: Number(kind?.counter ?? 0),
		};
	}

	private async cleanUp(): Promise<void> {
		await Promise.all(this.mains.map(async (main) => await this.kill(main)));
		if (this.db?.isInitialized) await this.db.destroy();
		if (this.databaseName !== '') {
			await this.postgresAdmin(`DROP DATABASE IF EXISTS ${this.databaseName} WITH (FORCE)`);
		}
		for (const folder of this.folders) rmSync(folder, { recursive: true, force: true });
	}

	async run(): Promise<Run> {
		try {
			await this.createDatabase();
			for (let index = 0; index < this.scenario.mains; index++) {
				const folder = this.dialect === 'sqlite' ? this.folders[0] : this.folder();
				this.mains.push({ hostId: `main-${index}`, folder, child: undefined });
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

function takenOver(history: History, held: HeldKey, before = Infinity): boolean {
	return history.claims.some(
		(claim) => claim.key === held.key && claim.token > held.token && time(claim) < before,
	);
}

/** Why the fault of the scenario had no effect, or `undefined` when it had one. */
export function missingEffect(effect: Effect, { history, events }: Run): string | undefined {
	const [first] = events;
	const held = events.flatMap((event) => event.heldBefore);
	let missing: string | undefined;

	if (effect === 'takeover') {
		if (!held.some((key) => takenOver(history, key))) missing = 'no key of the hit main moved';
	} else if (effect === 'takeover-of-every-key') {
		const kept = held.filter((key) => !takenOver(history, key));
		if (held.length === 0 || kept.length > 0) missing = `${kept.length} keys kept their token`;
	} else if (effect === 'takeover-before-thaw') {
		const late = held.filter((key) => !takenOver(history, key, first.endedAt));
		if (held.length === 0 || late.length > 0) {
			missing = `${late.length} of ${held.length} keys had no new holder before the thaw`;
		}
	} else if (effect === 'writes-blocked-sessions-kept') {
		const during = history.writes.filter(
			(row) => time(row) > first.startedAt && time(row) < first.endedAt,
		);
		if (during.length > 0) missing = `${during.length} writes committed during the lock`;
		else if (!first.sessionsKept) missing = 'a session was lost during the lock';
	} else if (effect === 'leases-reclaimed') {
		const bySessionFromAfter = history.claims.some(
			(claim) => time(claim) > first.startedAt && !first.sessionsBefore.includes(claim.sessionId),
		);
		if (!bySessionFromAfter) missing = 'no new session claimed a lease after the fault started';
	} else {
		const recreated = events.flatMap((event) =>
			event.recreatedKeys.map((key) => ({ key, at: event.startedAt })),
		);
		const unclaimed = recreated.filter(
			({ key, at }) => !history.claims.some((claim) => claim.key === key && time(claim) > at),
		);
		const unsynced = events.filter((event) => event.syncsCompleted === 0);
		if (recreated.length === 0 || unclaimed.length > 0) {
			missing = `${unclaimed.length} of ${recreated.length} re-created keys got no claim after their re-creation`;
		} else if (unsynced.length > 0) {
			missing = `no sync completed in ${unsynced.length} of ${events.length} churn rounds`;
		}
	}
	return missing;
}
