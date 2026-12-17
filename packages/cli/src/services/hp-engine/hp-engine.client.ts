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
	HpExecutionStatus,
	HpNodeStepResult,
	HpStartExecutionInput,
	HpStartExecutionResult,
	HpWaitExecutionResult,
} from './hp-engine.types';

const execFileAsync = promisify(execFile);
const MAX_COMPILED_CACHE_ENTRIES = 128;
const DEFAULT_TENANT_ID = 'default';
const VALID_TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const SCOPED_WORKFLOW_PREFIX_PATTERN = /^hp_[0-9a-f]{16}_/;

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

/**
 * HTTP admin client and `wfc-rs` compiler wrapper for driving an external `wfrt-rs` HP Engine.
 */
@Service()
export class HpEngineClient {
	private readonly compiledCache = new Map<string, Buffer>();

	private readonly deployedVersionByWorkflow = new Map<string, string>();

	constructor(private readonly engineConfig: EngineConfig) {}

	private getBaseUrl(): string {
		return this.engineConfig.hpEngineBaseUrl.replace(/\/+$/, '');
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
		const workflowJson = JSON.stringify({
			id: remoteWorkflowId,
			name: workflowData.name,
			nodes: workflowData.nodes,
			connections: workflowData.connections,
			settings: workflowData.settings ?? {},
		});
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
	 * Compiles and hot-deploys a workflow to `wfrt-rs` if its content hash changed.
	 */
	async ensureWorkflowDeployed(workflowData: IWorkflowBase): Promise<void> {
		const remoteWorkflowId = this.toRemoteWorkflowId(workflowData.id);
		const { hash, wfbc } = await this.compileWorkflow(workflowData);
		if (this.deployedVersionByWorkflow.get(remoteWorkflowId) === hash) {
			return;
		}
		await this.deployWorkflow(remoteWorkflowId, wfbc);
		await this.setWorkflowActive(remoteWorkflowId, true);
		this.deployedVersionByWorkflow.set(remoteWorkflowId, hash);
	}

	async deployWorkflow(workflowId: string, wfbc: Uint8Array): Promise<HpDeployWorkflowResult> {
		const response = await this.fetchAdmin(
			'POST',
			`/_admin/deploy/${encodeURIComponent(workflowId)}`,
			new Uint8Array(wfbc),
			'application/octet-stream',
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
		const response = await this.fetchAdmin(
			'PATCH',
			`/_admin/workflows/${encodeURIComponent(workflowId)}`,
			JSON.stringify({ active }),
			'application/json',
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

	async getReady(): Promise<boolean> {
		try {
			const response = await this.fetchAdmin('GET', '/_admin/ready', undefined, undefined, 2_000);
			return response.status === 200;
		} catch {
			return false;
		}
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
	): Promise<Response> {
		const baseUrl = this.getBaseUrl();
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
			return await fetch(`${baseUrl}${path}`, {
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
