import { poll } from './poll';

/** Runs one command in a container and returns its trimmed output. */
type Exec = (command: string[]) => Promise<string>;

export const FINAL_STATUSES: readonly string[] = ['success', 'error', 'crashed', 'canceled'];
export const ENGINE_FINAL_STATUSES: readonly string[] = ['completed', 'failed', 'cancelled'];
const PENDING_STATUSES = ['', 'new', 'running', 'waiting'];
const STALLED_ERROR = 'failed to be processed too many times';
/** Releases 2.42 to 2.48 set a stalled execution to `crashed` first and write its error in a later step. */
const STALLED_ERROR_TIMEOUT_MS = 5_000;

export interface ExecutionState {
	status: string;
	finished: boolean;
	stalledError: boolean;
}

const quote = (text: string): string => `'${text.replace(/'/g, "''")}'`;

/** Splits `psql -tA` or `redis-cli --raw` output into non-empty lines. */
export const lines = (output: string): string[] => output.split('\n').filter(Boolean);

/** Parses `HGETALL` output into a record, leaving out the bulky `data` and `opts` fields. */
function parseHash(output: string): Record<string, string> {
	const flat = output.split('\n');
	const hash: Record<string, string> = {};
	for (let i = 0; i + 1 < flat.length; i += 2) {
		if (flat[i] !== 'data' && flat[i] !== 'opts') hash[flat[i]] = flat[i + 1];
	}
	return hash;
}

/** Postgres probes over `psql` in the stack's Postgres container. */
export class PostgresProbe {
	constructor(private readonly exec: Exec) {}

	async sql(query: string): Promise<string> {
		return await this.exec(['psql', '-U', 'n8n_user', '-d', 'n8n_db', '-tAc', query]);
	}

	async execution(id: string): Promise<ExecutionState> {
		const row = await this.sql(
			`select e.status, e.finished, exists (select 1 from execution_data d where d."executionId" = e.id and strpos(d.data, ${quote(STALLED_ERROR)}) > 0) from execution_entity e where e.id = ${Number(id)}`,
		);
		const [status = '', finished, stalledError] = row.split('|');
		return { status, finished: finished === 't', stalledError: stalledError === 't' };
	}

	async executionDataContains(id: string, text: string): Promise<boolean> {
		const count = await this.sql(
			`select count(*) from execution_data where "executionId" = ${Number(id)} and strpos(data, ${quote(text)}) > 0`,
		);
		return count !== '0';
	}

	/** Execution ids of a workflow, oldest first. */
	async executionsOf(workflowId: string): Promise<string[]> {
		const ids = await this.sql(
			`select id from execution_entity where "workflowId" = ${quote(workflowId)} order by id`,
		);
		return lines(ids);
	}

	/** Status of every execution of a workflow, by id. */
	async statusesOf(workflowId: string): Promise<Record<string, string>> {
		const rows = await this.sql(
			`select id, status from execution_entity where "workflowId" = ${quote(workflowId)} order by id`,
		);
		return Object.fromEntries(lines(rows).map((row) => row.split('|') as [string, string]));
	}

	/** Waits until the execution leaves new, running and waiting, or the timeout passes; a crashed one gets up to 5 s more for its stalled error. */
	async waitForExecution(id: string, timeoutMs: number): Promise<ExecutionState> {
		const execution = await this.waitForStatus(id, (s) => !PENDING_STATUSES.includes(s), timeoutMs);
		if (execution.status !== 'crashed') return execution;
		return await poll(
			async () => await this.execution(id),
			({ stalledError }) => stalledError,
			STALLED_ERROR_TIMEOUT_MS,
		);
	}

	async waitForStatus(
		id: string,
		done: (status: string) => boolean,
		timeoutMs: number,
	): Promise<ExecutionState> {
		return await poll(
			async () => await this.execution(id),
			(execution) => done(execution.status),
			timeoutMs,
		);
	}
}

/** Postgres probe for the engine v2 database, `n8n_engine`. */
export class EngineProbe {
	constructor(private readonly query: (sql: string) => Promise<string>) {}

	async sql(query: string): Promise<string> {
		return await this.query(query);
	}
}

export interface BullState {
	wait: string[];
	active: string[];
	failed: string[];
	job?: Record<string, string | boolean>;
}

/** Redis probes over `redis-cli` in the stack's Redis container. */
export class RedisProbe {
	constructor(private readonly exec: Exec) {}

	async redis(...args: string[]): Promise<string> {
		return await this.exec(['redis-cli', '--raw', ...args]);
	}

	/** Bull state of the default queue, and of one job when given. */
	async bull(jobId?: string): Promise<BullState> {
		// Reads in the order a job moves forward: wait, active, failed.
		const wait = await this.redis('LRANGE', 'bull:jobs:wait', '0', '-1');
		const active = await this.redis('LRANGE', 'bull:jobs:active', '0', '-1');
		const failed = await this.redis('ZRANGE', 'bull:jobs:failed', '0', '-1');
		const state: BullState = { wait: lines(wait), active: lines(active), failed: lines(failed) };
		if (jobId) state.job = await this.bullJob(jobId);
		return state;
	}

	/** Bull job hash plus whether the job key and its lock exist. */
	async bullJob(jobId: string): Promise<Record<string, string | boolean>> {
		const key = `bull:jobs:${jobId}`;
		const hash = await this.redis('HGETALL', key);
		const exists = await this.redis('EXISTS', key);
		const lock = await this.redis('EXISTS', `${key}:lock`);
		return { ...parseHash(hash), exists: exists === '1', lock: lock === '1' };
	}

	/** Host id of the current multi-main leader, or undefined when the key is vacant. */
	async leader(): Promise<string | undefined> {
		return (await this.redis('GET', 'n8n:main_instance_leader')) || undefined;
	}
}
