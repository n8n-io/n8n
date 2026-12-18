import { createDispatcherTransport } from '@n8n/backend-network/transport';
import { EngineConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import type { IWorkflowBase } from 'n8n-workflow';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type {
	HpCompletionOutcome,
	HpDeployWorkflowResult,
	HpExecutionRecord,
	HpLifecycleBatch,
	HpLifecycleEvent,
	HpExecutionStatus,
	HpNodeStepResult,
	HpStartExecutionInput,
	HpStartExecutionResult,
	HpTriggerConfigInput,
	HpTriggerHeartbeatInput,
	HpTriggerHeartbeatResult,
	HpTriggerIngestEvent,
	HpTriggerIngestOutcome,
	HpTriggerIngestResult,
	HpTriggerLease,
	HpWaitExecutionResult,
} from './hp-engine.types';

const execFileAsync = promisify(execFile);
const MAX_COMPILED_CACHE_ENTRIES = 128;
/**
 * wfrt-rs runs the workflow inside `POST /_admin/executions` and answers when the run
 * ends, so starting a run takes as long as the run itself: allow as long as `waitForRun`.
 */
const START_EXECUTION_TIMEOUT_MS = 60 * 60 * 1000;
const DEFAULT_TENANT_ID = 'default';
const VALID_TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SCOPED_WORKFLOW_PREFIX_PATTERN = /^hp_[0-9a-f]{16}_/;

/** Node types that call this instance's public API from `wfrt-rs` with an `n8nApi` credential. */
const N8N_API_CREDENTIAL_NODE_TYPES = new Set([
	'n8n-nodes-base.dataTable',
	'n8n-nodes-base.dataTableTool',
]);

export class HpEngineRequestError extends Error {
	constructor(
		message: string,
		readonly status?: number,
		readonly errorCode?: string,
	) {
		super(message);
		this.name = 'HpEngineRequestError';
	}
}

function asExecutionStatus(value: unknown): HpExecutionStatus {
	if (
		value === 'running' ||
		value === 'success' ||
		value === 'error' ||
		value === 'canceled' ||
		value === 'crashed'
	) {
		return value;
	}
	return 'error';
}

function parseStepResult(raw: Record<string, unknown>): HpNodeStepResult {
	return {
		nodeName: String(raw.nodeName ?? raw.node_name ?? ''),
		status: raw.status === 'error' ? 'error' : 'success',
		itemCount: typeof raw.itemCount === 'number' ? raw.itemCount : Number(raw.item_count ?? 0),
		error: typeof raw.error === 'string' ? raw.error : null,
		outputs: raw.outputs ?? null,
	};
}

function parseExecutionRecord(raw: Record<string, unknown>): HpExecutionRecord {
	const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
	return {
		executionId: String(raw.executionId ?? raw.execution_id ?? ''),
		workflowId: String(raw.workflowId ?? raw.workflow_id ?? ''),
		workflowVersion: String(raw.workflowVersion ?? raw.workflow_version ?? ''),
		tenantId: String(raw.tenantId ?? raw.tenant_id ?? 'default'),
		mode: String(raw.mode ?? 'manual'),
		billable: raw.billable === true,
		status: asExecutionStatus(raw.status),
		startedAtMs: Number(raw.startedAtMs ?? raw.started_at_ms ?? Date.now()),
		stoppedAtMs:
			raw.stoppedAtMs !== null && raw.stoppedAtMs !== undefined
				? Number(raw.stoppedAtMs)
				: raw.stopped_at_ms !== null && raw.stopped_at_ms !== undefined
					? Number(raw.stopped_at_ms)
					: null,
		retryOf:
			typeof raw.retryOf === 'string'
				? raw.retryOf
				: typeof raw.retry_of === 'string'
					? raw.retry_of
					: null,
		parentExecutionId:
			typeof raw.parentExecutionId === 'string'
				? raw.parentExecutionId
				: typeof raw.parent_execution_id === 'string'
					? raw.parent_execution_id
					: null,
		isSubWorkflow: raw.isSubWorkflow === true || raw.is_sub_workflow === true,
		fuelUsed: Number(raw.fuelUsed ?? raw.fuel_used ?? 0),
		error: typeof raw.error === 'string' ? raw.error : null,
		steps: rawSteps.filter(isRecord).map(parseStepResult),
	};
}

function parseCompletionOutcome(raw: Record<string, unknown>): HpCompletionOutcome {
	return {
		executionId: String(raw.executionId ?? raw.execution_id ?? ''),
		cursor: Number(raw.cursor ?? 0),
		status: asExecutionStatus(raw.status),
		endedAtMs:
			raw.endedAtMs !== null && raw.endedAtMs !== undefined
				? Number(raw.endedAtMs)
				: raw.ended_at_ms !== null && raw.ended_at_ms !== undefined
					? Number(raw.ended_at_ms)
					: null,
		errorMessage:
			typeof raw.errorMessage === 'string'
				? raw.errorMessage
				: typeof raw.error_message === 'string'
					? raw.error_message
					: null,
	};
}

function parseTriggerLease(raw: Record<string, unknown>): HpTriggerLease {
	return {
		tenantId: String(raw.tenant_id ?? raw.tenantId ?? ''),
		triggerId: String(raw.trigger_id ?? raw.triggerId ?? ''),
		ownerId: String(raw.owner_id ?? raw.ownerId ?? ''),
		fencingToken: Number(raw.fencing_token ?? raw.fencingToken ?? 0),
		acquiredAtMs: Number(raw.acquired_at_ms ?? raw.acquiredAtMs ?? 0),
		expiresAtMs: Number(raw.expires_at_ms ?? raw.expiresAtMs ?? 0),
	};
}

function parseIngestOutcome(raw: Record<string, unknown>): HpTriggerIngestOutcome {
	const rawStatus = String(raw.status ?? 'accepted');
	const status: HpTriggerIngestOutcome['status'] =
		rawStatus === 'duplicate' || rawStatus === 'filtered' || rawStatus === 'backpressured'
			? rawStatus
			: 'accepted';
	const execId = raw.execution_id ?? raw.executionId;
	return {
		dedupKey: String(raw.dedup_key ?? raw.dedupKey ?? ''),
		status,
		executionId: typeof execId === 'string' && execId.length > 0 ? execId : null,
	};
}

/**
 * HTTP admin client and `wfc-rs` compiler wrapper for driving an external `wfrt-rs` HP Engine.
 */
@Service()
export class HpEngineClient {
	private readonly compiledCache = new Map<string, Buffer>();

	private readonly deployedVersionByWorkflow = new Map<string, string>();

	/**
	 * `POST /_admin/executions` answers only when the run ends, which can take longer than the
	 * 5 minutes undici waits for response headers by default. Each call keeps its own limit
	 * through the AbortController in `fetchAdmin`; this only lifts undici's own cap.
	 */
	private readonly engineFetch = createDispatcherTransport({
		proxy: false,
		timeouts: {
			headersTimeout: START_EXECUTION_TIMEOUT_MS,
			bodyTimeout: START_EXECUTION_TIMEOUT_MS,
		},
	}).asCustomFetch();

	constructor(private readonly engineConfig: EngineConfig) {}

	private getBaseUrl(): string {
		return this.engineConfig.hpEngineBaseUrl.replace(/\/+$/, '');
	}

	/** Whether `N8N_HP_ENGINE_NODE_URLS` names the nodes of a clustered engine. */
	isClustered(): boolean {
		return this.engineConfig.hpEngineNodeUrls.trim().length > 0;
	}

	/** Direct URLs of every engine node; the base URL alone when the engine is not clustered. */
	getNodeBaseUrls(): string[] {
		const urls = this.engineConfig.hpEngineNodeUrls
			.split(',')
			.map((url) => url.trim().replace(/\/+$/, ''))
			.filter((url) => url.length > 0);
		return urls.length > 0 ? urls : [this.getBaseUrl()];
	}

	/**
	 * Runs `fn` against every engine node. A clustered engine does not replicate deploys, so
	 * each node needs its own. Succeeds when at least one node succeeds, so a node that is
	 * restarting does not stop runs; it gets the workflow again on its next 404.
	 */
	private async onEveryNode<T>(fn: (baseUrl: string) => Promise<T>): Promise<T> {
		const results = await Promise.allSettled(this.getNodeBaseUrls().map(fn));
		const ok = results.find(
			(r): r is PromiseFulfilledResult<Awaited<T>> => r.status === 'fulfilled',
		);
		if (ok) return ok.value;
		throw (results[0] as PromiseRejectedResult).reason;
	}

	private hasExplicitTenantId(): boolean {
		return this.engineConfig.hpEngineTenantId.length > 0;
	}

	/**
	 * Returns the validated tenant ID for `X-Tenant-Id` requests.
	 */
	getTenantId(): string {
		const raw = this.engineConfig.hpEngineTenantId;
		if (raw.length === 0) {
			return DEFAULT_TENANT_ID;
		}
		if (!VALID_TENANT_ID_PATTERN.test(raw)) {
			throw new HpEngineRequestError(
				'N8N_HP_ENGINE_TENANT_ID must be 1-128 characters matching [a-zA-Z0-9._-] and start with an alphanumeric character',
			);
		}
		return raw;
	}

	private getTenantWorkflowPrefix(): string {
		const tenantId = this.getTenantId();
		const digest = createHash('sha256').update(tenantId).digest('hex').slice(0, 16);
		return `hp_${digest}_`;
	}

	/**
	 * Maps a local n8n workflow ID to a tenant-scoped `wfrt-rs` workflow ID
	 * when `N8N_HP_ENGINE_TENANT_ID` is configured, preventing workflow registry
	 * collisions across tenants sharing one `wfrt-rs` server.
	 */
	toRemoteWorkflowId(workflowId: string): string {
		if (!this.hasExplicitTenantId()) {
			return workflowId;
		}
		return `${this.getTenantWorkflowPrefix()}${workflowId}`;
	}

	/**
	 * Unwraps a `wfrt-rs` workflow ID back to the local n8n workflow ID.
	 * Returns `null` if the remote ID belongs to another tenant's namespace.
	 */
	fromRemoteWorkflowId(remoteWorkflowId: string): string | null {
		if (!this.hasExplicitTenantId()) {
			if (SCOPED_WORKFLOW_PREFIX_PATTERN.test(remoteWorkflowId)) {
				return null;
			}
			return remoteWorkflowId;
		}
		const prefix = this.getTenantWorkflowPrefix();
		if (!remoteWorkflowId.startsWith(prefix)) {
			return null;
		}
		return remoteWorkflowId.slice(prefix.length);
	}

	private getHeaders(contentType?: string): Record<string, string> {
		const headers: Record<string, string> = {
			'x-tenant-id': this.getTenantId(),
		};
		if (this.engineConfig.hpEngineAdminToken) {
			headers.authorization = `Bearer ${this.engineConfig.hpEngineAdminToken}`;
		}
		if (contentType) {
			headers['content-type'] = contentType;
		}
		return headers;
	}

	/**
	 * Compiles an n8n workflow to `.wfbc` bytecode via `wfc-rs compile-workflow`.
	 * Caches compiled output by content hash.
	 */
	async compileWorkflow(workflowData: IWorkflowBase): Promise<{ hash: string; wfbc: Buffer }> {
		const binaryPath = this.engineConfig.hpEngineWfcBinaryPath;
		if (!binaryPath) {
			throw new HpEngineRequestError('N8N_HP_ENGINE_WFC_BINARY_PATH is not configured');
		}

		const remoteWorkflowId = this.toRemoteWorkflowId(workflowData.id);
		const workflowJson = this.toEngineWorkflowJson(remoteWorkflowId, workflowData);
		const hash = createHash('sha256').update(workflowJson).digest('hex');
		const cached = this.compiledCache.get(hash);
		if (cached) return { hash, wfbc: cached };

		const tempDir = await mkdtemp(join(tmpdir(), 'n8n-hp-compile-'));
		const inputPath = join(tempDir, 'workflow.json');
		const outputPath = join(tempDir, 'workflow.wfbc');
		try {
			await writeFile(inputPath, workflowJson, 'utf8');
			await execFileAsync(binaryPath, ['compile-workflow', inputPath, outputPath], {
				timeout: this.engineConfig.hpEngineTimeoutMs,
			});
			const wfbc = await readFile(outputPath);

			if (this.compiledCache.size >= MAX_COMPILED_CACHE_ENTRIES) {
				const oldest = this.compiledCache.keys().next().value;
				if (oldest !== undefined) this.compiledCache.delete(oldest);
			}
			this.compiledCache.set(hash, wfbc);
			return { hash, wfbc };
		} finally {
			await rm(tempDir, { recursive: true, force: true });
		}
	}

	/**
	 * Hot-deploys a workflow to `wfrt-rs` if its content hash changed.
	 *
	 * Sends the workflow JSON, which `wfrt-rs` compiles with the real node graph. A raw
	 * `.wfbc` deploy is registered as a single synthetic "Webhook -> Main" plan, so the
	 * engine would record two fake steps instead of the workflow's nodes.
	 */
	async ensureWorkflowDeployed(workflowData: IWorkflowBase): Promise<void> {
		const remoteWorkflowId = this.toRemoteWorkflowId(workflowData.id);
		const workflowJson = this.toEngineWorkflowJson(remoteWorkflowId, workflowData);
		const hash = createHash('sha256').update(workflowJson).digest('hex');
		if (this.deployedVersionByWorkflow.get(remoteWorkflowId) === hash) {
			return;
		}
		await this.deployWorkflowJson(remoteWorkflowId, workflowJson);
		await this.setWorkflowActive(remoteWorkflowId, true);
		this.deployedVersionByWorkflow.set(remoteWorkflowId, hash);
	}

	async deployWorkflow(workflowId: string, wfbc: Uint8Array): Promise<HpDeployWorkflowResult> {
		return await this.postDeploy(workflowId, new Uint8Array(wfbc), 'application/octet-stream');
	}

	async deployWorkflowJson(
		workflowId: string,
		workflowJson: string,
	): Promise<HpDeployWorkflowResult> {
		return await this.postDeploy(workflowId, workflowJson, 'application/json');
	}

	private async postDeploy(
		workflowId: string,
		body: BodyInit,
		contentType: string,
	): Promise<HpDeployWorkflowResult> {
		return await this.onEveryNode(
			async (baseUrl) => await this.postDeployTo(baseUrl, workflowId, body, contentType),
		);
	}

	private async postDeployTo(
		baseUrl: string,
		workflowId: string,
		body: BodyInit,
		contentType: string,
	): Promise<HpDeployWorkflowResult> {
		const response = await this.fetchAdmin(
			'POST',
			`/_admin/deploy/${encodeURIComponent(workflowId)}`,
			body,
			contentType,
			undefined,
			baseUrl,
		);
		const text = await response.text();
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs deployWorkflow failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		const obj = isRecord(parsed) ? parsed : {};
		return {
			status: String(obj.status ?? 'deployed'),
			workflowId: String(obj.workflow_id ?? obj.workflowId ?? workflowId),
			versionHash: String(obj.version_hash ?? obj.versionHash ?? ''),
			versionCount: Number(obj.version_count ?? obj.versionCount ?? 0),
		};
	}

	async setWorkflowActive(workflowId: string, active: boolean): Promise<void> {
		await this.onEveryNode(
			async (baseUrl) => await this.setWorkflowActiveOn(baseUrl, workflowId, active),
		);
	}

	private async setWorkflowActiveOn(
		baseUrl: string,
		workflowId: string,
		active: boolean,
	): Promise<void> {
		const response = await this.fetchAdmin(
			'PATCH',
			`/_admin/workflows/${encodeURIComponent(workflowId)}`,
			JSON.stringify({ active }),
			'application/json',
			undefined,
			baseUrl,
		);
		if (!response.ok) {
			const text = await response.text().catch(() => '');
			throw new HpEngineRequestError(
				`wfrt-rs setWorkflowActive failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
	}

	async startExecution(input: HpStartExecutionInput): Promise<HpStartExecutionResult> {
		const tenantId = this.getTenantId();
		const payload: Record<string, unknown> = {
			workflow_id: this.toRemoteWorkflowId(input.workflowId),
			tenant_id: tenantId,
			...(input.executionId !== undefined ? { execution_id: input.executionId } : {}),
			...(input.mode !== undefined ? { mode: input.mode } : {}),
			...(input.input !== undefined ? { input: input.input } : {}),
		};
		const response = await this.fetchAdmin(
			'POST',
			'/_admin/executions',
			JSON.stringify(payload),
			'application/json',
			START_EXECUTION_TIMEOUT_MS,
		);
		const text = await response.text().catch(() => '');
		if (response.status === 409) {
			const parsedErr: unknown = text ? JSON.parse(text) : {};
			if (isRecord(parsedErr) && parsedErr.error === 'execution_exists') {
				return { created: false, alreadyExists: true, execution: null };
			}
		}
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs startExecution failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		return {
			created: true,
			alreadyExists: false,
			execution: isRecord(parsed) ? parseExecutionRecord(parsed) : null,
		};
	}

	async waitExecution(executionId: string, timeoutMs?: number): Promise<HpWaitExecutionResult> {
		const effectiveTimeout = timeoutMs ?? this.engineConfig.hpEngineTimeoutMs;
		const path = `/_admin/executions/${encodeURIComponent(executionId)}/wait?timeout_ms=${encodeURIComponent(String(effectiveTimeout))}`;
		const response = await this.fetchAdmin(
			'GET',
			path,
			undefined,
			undefined,
			effectiveTimeout + 2_000,
		);
		if (response.status === 408 || response.status === 204) {
			return { timedOut: true, outcome: null };
		}
		if (response.status === 403 || response.status === 404) {
			return { timedOut: false, outcome: null };
		}
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs waitExecution failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		if (isRecord(parsed) && (parsed.timed_out === true || parsed.timedOut === true)) {
			return { timedOut: true, outcome: null };
		}
		return {
			timedOut: false,
			outcome: isRecord(parsed) ? parseCompletionOutcome(parsed) : null,
		};
	}

	/**
	 * Reads this tenant's lifecycle events after `after`, oldest first, from `baseUrl` (one node
	 * of a clustered engine, whose events stay on that node) or from the engine base URL.
	 */
	async listEvents(after: number, limit: number, baseUrl?: string): Promise<HpLifecycleBatch> {
		const response = await this.fetchAdmin(
			'GET',
			`/_admin/events?after=${encodeURIComponent(String(after))}&limit=${encodeURIComponent(String(limit))}`,
			undefined,
			undefined,
			undefined,
			baseUrl,
		);
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs listEvents failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		const obj = isRecord(parsed) ? parsed : {};
		const tenantId = this.getTenantId();
		const events = (Array.isArray(obj.events) ? obj.events : [])
			.filter(isRecord)
			.map(
				(e): HpLifecycleEvent => ({
					cursor: Number(e.cursor ?? 0),
					kind: String(e.kind ?? ''),
					executionId: String(e.execution_id ?? ''),
					workflowId: String(e.workflow_id ?? ''),
					tenantId: String(e.tenant_id ?? ''),
					mode: String(e.mode ?? ''),
					status: String(e.status ?? ''),
					startedAtMs: Number(e.started_at_ms ?? 0),
					endedAtMs: typeof e.ended_at_ms === 'number' ? e.ended_at_ms : null,
					isSubWorkflow: e.is_sub_workflow === true,
				}),
			)
			// The engine filters by X-Tenant-Id; check again so another tenant's run is never recorded.
			.filter((e) => e.tenantId === tenantId);
		return {
			events,
			nextCursor: Number(obj.next_cursor ?? after),
			gapDetected: obj.gap_detected === true,
		};
	}

	async getExecution(executionId: string): Promise<HpExecutionRecord | null> {
		const expectedTenantId = this.getTenantId();
		const response = await this.fetchAdmin(
			'GET',
			`/_admin/executions/${encodeURIComponent(executionId)}`,
		);
		if (response.status === 403 || response.status === 404) return null;
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs getExecution failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : null;
		if (!isRecord(parsed)) return null;
		const record = parseExecutionRecord(parsed);
		if (record.tenantId !== expectedTenantId) return null;
		return record;
	}

	async cancelExecution(executionId: string): Promise<boolean> {
		// Verify execution ownership before requesting cancellation.
		const owned = await this.getExecution(executionId);
		if (!owned) return false;

		const response = await this.fetchAdmin(
			'POST',
			`/_admin/cancel/${encodeURIComponent(executionId)}`,
		);
		if (response.status === 403 || response.status === 404) return false;
		return response.ok;
	}

	async putTriggerConfig(triggerId: string, config: HpTriggerConfigInput): Promise<void> {
		const payload: Record<string, unknown> = {
			workflow_id: this.toRemoteWorkflowId(config.workflowId),
			protocol: config.protocol,
			ack_mode: config.ackMode ?? 'ack_on_durable_accept',
			...(config.enabled !== undefined ? { enabled: config.enabled } : {}),
			...(config.dedupTtlMs !== undefined ? { dedup_ttl_ms: config.dedupTtlMs } : {}),
			...(config.maxInflight !== undefined ? { max_inflight: config.maxInflight } : {}),
			...(config.rateLimitPerSec !== undefined
				? { rate_limit_per_sec: config.rateLimitPerSec }
				: {}),
			...(config.filter !== undefined ? { filter: config.filter } : {}),
		};
		const response = await this.fetchAdmin(
			'PUT',
			`/_admin/triggers/config/${encodeURIComponent(triggerId)}`,
			JSON.stringify(payload),
			'application/json',
		);
		if (!response.ok) {
			const text = await response.text().catch(() => '');
			throw new HpEngineRequestError(
				`wfrt-rs putTriggerConfig failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
	}

	async getTriggerConfig(triggerId: string): Promise<Record<string, unknown> | null> {
		const response = await this.fetchAdmin(
			'GET',
			`/_admin/triggers/config/${encodeURIComponent(triggerId)}`,
		);
		if (response.status === 403 || response.status === 404) return null;
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs getTriggerConfig failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : null;
		return isRecord(parsed) ? parsed : null;
	}

	async deleteTriggerConfig(triggerId: string): Promise<boolean> {
		const response = await this.fetchAdmin(
			'DELETE',
			`/_admin/triggers/config/${encodeURIComponent(triggerId)}`,
		);
		if (response.status === 403 || response.status === 404) return false;
		if (!response.ok) {
			const text = await response.text().catch(() => '');
			throw new HpEngineRequestError(
				`wfrt-rs deleteTriggerConfig failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		return true;
	}

	async acquireTriggerLease(
		triggerId: string,
		ownerId: string,
		ttlMs = 30_000,
	): Promise<HpTriggerLease> {
		const response = await this.fetchAdmin(
			'POST',
			'/_admin/triggers/leases',
			JSON.stringify({ trigger_id: triggerId, owner_id: ownerId, ttl_ms: ttlMs }),
			'application/json',
		);
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs acquireTriggerLease failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		return parseTriggerLease(isRecord(parsed) ? parsed : {});
	}

	async renewTriggerLease(
		triggerId: string,
		ownerId: string,
		ttlMs = 30_000,
	): Promise<HpTriggerLease> {
		const response = await this.fetchAdmin(
			'PUT',
			'/_admin/triggers/leases',
			JSON.stringify({ trigger_id: triggerId, owner_id: ownerId, ttl_ms: ttlMs }),
			'application/json',
		);
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs renewTriggerLease failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		return parseTriggerLease(isRecord(parsed) ? parsed : {});
	}

	async releaseTriggerLease(triggerId: string, ownerId: string): Promise<boolean> {
		const params = new URLSearchParams({ trigger_id: triggerId, owner_id: ownerId });
		const response = await this.fetchAdmin(
			'DELETE',
			`/_admin/triggers/leases?${params.toString()}`,
		);
		if (response.status === 403 || response.status === 404) return false;
		if (!response.ok) {
			const text = await response.text().catch(() => '');
			throw new HpEngineRequestError(
				`wfrt-rs releaseTriggerLease failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		return true;
	}

	async listTriggerLeases(): Promise<HpTriggerLease[]> {
		const response = await this.fetchAdmin('GET', '/_admin/triggers/leases');
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs listTriggerLeases failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		const rawLeases = isRecord(parsed) && Array.isArray(parsed.leases) ? parsed.leases : [];
		return rawLeases.filter(isRecord).map(parseTriggerLease);
	}

	async ingestTriggerEvents(input: {
		triggerId: string;
		ownerId?: string;
		fencingToken: number;
		workflowId?: string;
		events: HpTriggerIngestEvent[];
	}): Promise<HpTriggerIngestResult> {
		const payload: Record<string, unknown> = {
			trigger_id: input.triggerId,
			fencing_token: input.fencingToken,
			...(input.ownerId !== undefined ? { owner_id: input.ownerId } : {}),
			...(input.workflowId !== undefined
				? { workflow_id: this.toRemoteWorkflowId(input.workflowId) }
				: {}),
			events: input.events.map((ev) => ({
				dedup_key: ev.dedupKey,
				payload: ev.payload,
				...(ev.executionId !== undefined ? { execution_id: ev.executionId } : {}),
			})),
		};
		const response = await this.fetchAdmin(
			'POST',
			'/_admin/triggers/ingest',
			JSON.stringify(payload),
			'application/json',
		);
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs ingestTriggerEvents failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		const obj = isRecord(parsed) ? parsed : {};
		const rawResults = Array.isArray(obj.results) ? obj.results : [];
		return {
			status: String(obj.status ?? 'ok'),
			tenantId: String(obj.tenant_id ?? obj.tenantId ?? this.getTenantId()),
			triggerId: String(obj.trigger_id ?? obj.triggerId ?? input.triggerId),
			accepted: Number(obj.accepted ?? 0),
			duplicate: Number(obj.duplicate ?? 0),
			filtered: Number(obj.filtered ?? 0),
			results: rawResults.filter(isRecord).map(parseIngestOutcome),
		};
	}

	async sendTriggerHeartbeat(input: HpTriggerHeartbeatInput): Promise<HpTriggerHeartbeatResult> {
		const payload: Record<string, unknown> = {
			trigger_id: input.triggerId,
			owner_id: input.ownerId,
			fencing_token: input.fencingToken,
			lag: input.lag ?? 0,
			inflight: input.inflight ?? 0,
			connected: input.connected ?? true,
			...(input.lastEventAtMs !== undefined ? { last_event_at_ms: input.lastEventAtMs } : {}),
			...(input.error !== undefined ? { error: input.error } : {}),
		};
		const response = await this.fetchAdmin(
			'POST',
			'/_admin/triggers/heartbeat',
			JSON.stringify(payload),
			'application/json',
		);
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs sendTriggerHeartbeat failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		const obj = isRecord(parsed) ? parsed : {};
		const rawAction = obj.action;
		const action: HpTriggerHeartbeatResult['action'] =
			rawAction === 'recycle' || rawAction === 'reload_config' || rawAction === 'stop'
				? rawAction
				: 'continue';
		return {
			action,
			...(typeof obj.health === 'string' ? { health: obj.health } : {}),
			...(typeof obj.reason === 'string' ? { reason: obj.reason } : {}),
		};
	}

	async getTriggerStatus(): Promise<Record<string, unknown>> {
		const response = await this.fetchAdmin('GET', '/_admin/triggers/status');
		const text = await response.text().catch(() => '');
		if (!response.ok) {
			throw new HpEngineRequestError(
				`wfrt-rs getTriggerStatus failed (${response.status}): ${text.slice(0, 500)}`,
				response.status,
			);
		}
		const parsed: unknown = text ? JSON.parse(text) : {};
		return isRecord(parsed) ? parsed : {};
	}

	async getReady(): Promise<boolean> {
		try {
			const response = await this.fetchAdmin('GET', '/_admin/ready', undefined, undefined, 2_000);
			return response.status === 200;
		} catch {
			return false;
		}
	}

	/**
	 * Serializes a workflow for `wfrt-rs`. Data table nodes have no credential in n8n, so the
	 * configured `n8nApi` credential is attached to them by reference: the engine resolves it
	 * through the Control Plane endpoint and never receives the key in the workflow.
	 */
	private toEngineWorkflowJson(remoteWorkflowId: string, workflowData: IWorkflowBase): string {
		const credentialId = this.engineConfig.hpEngineN8nApiCredentialId;
		const nodes = credentialId
			? workflowData.nodes.map((node) =>
					N8N_API_CREDENTIAL_NODE_TYPES.has(node.type) && !node.credentials?.n8nApi
						? {
								...node,
								credentials: {
									...node.credentials,
									n8nApi: { id: credentialId, name: 'n8n API (HP engine)' },
								},
							}
						: node,
				)
			: workflowData.nodes;
		return JSON.stringify({
			id: remoteWorkflowId,
			name: workflowData.name,
			nodes,
			connections: workflowData.connections,
			settings: workflowData.settings ?? {},
		});
	}

	/** Drops the cached deploy hash so the next `ensureWorkflowDeployed` deploys again. */
	forgetDeployment(workflowId: string): void {
		this.deployedVersionByWorkflow.delete(this.toRemoteWorkflowId(workflowId));
	}

	clearCache(): void {
		this.compiledCache.clear();
		this.deployedVersionByWorkflow.clear();
	}

	private async fetchAdmin(
		method: string,
		path: string,
		body?: BodyInit,
		contentType?: string,
		timeoutMs?: number,
		nodeBaseUrl?: string,
	): Promise<Response> {
		const baseUrl = nodeBaseUrl ?? this.getBaseUrl();
		if (!baseUrl) {
			throw new HpEngineRequestError('N8N_HP_ENGINE_BASE_URL is not configured');
		}
		const controller = new AbortController();
		const timer = setTimeout(
			() => controller.abort(),
			timeoutMs ?? this.engineConfig.hpEngineTimeoutMs,
		);
		timer.unref?.();
		try {
			return await this.engineFetch(`${baseUrl}${path}`, {
				method,
				headers: this.getHeaders(contentType),
				body,
				signal: controller.signal,
			});
		} finally {
			clearTimeout(timer);
		}
	}
}
