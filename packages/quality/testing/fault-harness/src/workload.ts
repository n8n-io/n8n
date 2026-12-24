import { sleep } from '@n8n/utils/sleep';
import { nanoid } from 'nanoid';

import type { EngineRunRecord, RunRecord } from './invariants';
import { ENGINE_FINAL_STATUSES, FINAL_STATUSES, lines } from './probes';
import type { HarnessStack } from './stack';
import { chain, nodes, webhookPath } from './workflows';

export interface WorkloadRequest {
	requestId: string;
	sentAt: number;
	status: number;
	accepted: boolean;
	ms: number;
	executionId?: string;
}

export interface Effect {
	requestId: string;
	executionId: string;
}

const TABLE = 'fault_harness_effects';

const LONG_JOB_INTERVAL_MS = 2_500;

/** The body n8n sends with status 200 while its database migrates, before any webhook route runs. */
export const STARTING_UP = 'n8n is starting up. Please wait';

/** Reads a webhook response: accepted, and the execution id it named if any. */
export function readResponse(
	status: number,
	body: string,
): Pick<WorkloadRequest, 'accepted' | 'executionId'> {
	const accepted = status === 200 && body !== STARTING_UP;
	return { accepted, executionId: accepted && body ? body : undefined };
}

type WorkloadHarness = Pick<HarnessStack, 'api' | 'db' | 'redis' | 'engineDb'>;

/**
 * Steady webhook traffic against one workflow that writes a row per run, so
 * invariants can tell lost, stuck and repeated work apart.
 */
export class Workload {
	private readonly requests: WorkloadRequest[] = [];

	private readonly inFlight = new Map<Promise<void>, () => void>();

	private timers: NodeJS.Timeout[] = [];

	private constructor(
		private readonly harness: WorkloadHarness,
		readonly workflowId: string,
		readonly path: string,
	) {}

	/** Creates the effects table, a Postgres credential and the workload workflow with `settings`. */
	static async setup(
		harness: WorkloadHarness,
		settings: Record<string, unknown> = {},
	): Promise<Workload> {
		await harness.db.sql(
			`create table if not exists ${TABLE} (request_id text not null, execution_id text not null, at timestamptz not null default now())`,
		);
		const credentialId = await harness.api.createCredential('fault-harness postgres', 'postgres', {
			host: 'postgres',
			database: 'n8n_db',
			user: 'n8n_user',
			password: 'test_password',
			port: 5432,
			ssl: 'disable',
		});
		const path = webhookPath('workload');
		const webhook = nodes.webhook(path);
		webhook.parameters.options = { responseData: '={{ $execution.id }}' };
		const record = nodes.postgresQuery(
			'Record Effect',
			`insert into ${TABLE} (execution_id, request_id) select $1, $2 from pg_sleep($3)`,
			'={{ [$execution.id, $json.body.requestId, $json.body.holdSeconds] }}',
			{ id: credentialId, name: 'fault-harness postgres' },
		);
		const workflowId = await harness.api.createWorkflow(
			chain('workload', [webhook, record], settings),
		);
		await harness.api.waitForWebhook(path);
		return new Workload(harness, workflowId, path);
	}

	private fire(longJobMs: number) {
		const requestId = nanoid(10);
		const sentAt = Date.now();
		const holdSeconds = longJobMs / 1000;
		const { result, abort } = this.harness.api.webhookInBackground(this.path, {
			requestId,
			holdSeconds,
		});
		const done = result.then(({ status, body, ms }) => {
			this.requests.push({ requestId, sentAt, status, ms, ...readResponse(status, body) });
			this.inFlight.delete(done);
		});
		this.inFlight.set(done, abort);
	}

	get completed(): number {
		return this.requests.length;
	}

	/** Sends `perSecond` requests a second until stopped, plus one that runs for `longJobMs` each 2.5 s when it is above 0. */
	start(perSecond: number, longJobMs = 0) {
		if (this.timers.length > 0) throw new Error('workload already running');
		this.timers.push(setInterval(() => this.fire(0), Math.max(1, Math.round(1000 / perSecond))));
		if (longJobMs > 0)
			this.timers.push(setInterval(() => this.fire(longJobMs), LONG_JOB_INTERVAL_MS));
	}

	async stop(timeoutMs = 30_000): Promise<WorkloadRequest[]> {
		for (const timer of this.timers) clearInterval(timer);
		this.timers = [];
		const aborter = setTimeout(() => {
			for (const abort of this.inFlight.values()) abort();
		}, timeoutMs);
		await Promise.all(this.inFlight.keys());
		clearTimeout(aborter);
		return [...this.requests].sort((a, b) => a.sentAt - b.sentAt);
	}

	async effects(): Promise<Effect[]> {
		return lines(
			await this.harness.db.sql(`select request_id, execution_id from ${TABLE} order by at`),
		).map((row) => {
			const [requestId, executionId] = row.split('|');
			return { requestId, executionId };
		});
	}

	/** Waits until every execution is final and the queue is empty, or the timeout passes, then reads the run. */
	async record(requests: WorkloadRequest[], settleTimeoutMs: number): Promise<RunRecord> {
		const deadline = Date.now() + settleTimeoutMs;
		for (;;) {
			const executions = await this.harness.db.statusesOf(this.workflowId);
			const { wait, active } = await this.harness.redis.bull();
			const settled =
				wait.length === 0 &&
				active.length === 0 &&
				Object.values(executions).every((status) => FINAL_STATUSES.includes(status));
			if (settled || Date.now() > deadline) {
				return { requests, executions, effects: await this.effects(), bull: { wait, active } };
			}
			await sleep(500);
		}
	}

	/** Waits until every engine v2 execution is final, or the timeout passes, then reads the run. */
	async recordEngine(
		requests: WorkloadRequest[],
		settleTimeoutMs: number,
	): Promise<EngineRunRecord> {
		const deadline = Date.now() + settleTimeoutMs;
		for (;;) {
			const executions = lines(
				await this.harness.engineDb.sql(
					`select e.id, e.status, coalesce(jsonb_path_query_first(e.trigger_outputs, '$.**.requestId') #>> '{}', ''), (select count(*) from workflow_step_execution s where s.execution_id = e.id and s.status in ('queued', 'running', 'waiting')) from workflow_execution e where e.workflow_id = '${this.workflowId}' order by e.created_at`,
				),
			).map((row) => {
				const [id, status, requestId, liveSteps] = row.split('|');
				return { id, status, requestId, liveSteps: Number(liveSteps) };
			});
			const settled = executions.every((e) => ENGINE_FINAL_STATUSES.includes(e.status));
			if (settled || Date.now() > deadline) {
				return { requests, executions, effects: await this.effects() };
			}
			await sleep(500);
		}
	}
}
