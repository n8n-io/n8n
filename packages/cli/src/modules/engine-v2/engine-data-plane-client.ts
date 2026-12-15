import { isObjectLiteral } from '@n8n/backend-common';
import type { HttpRequestClient } from '@n8n/backend-network';
import { EngineConfig } from '@n8n/config';
import { Service } from '@n8n/di';
import type {
	AuthenticatedCaller,
	CancelExecutionResponse,
	CountMetadataValuesRequest,
	CountMetadataValuesResponse,
	DeleteMetadataValueRequest,
	DeleteMetadataValueResponse,
	EngineErrorResponse,
	ExecutionMetadataEntry,
	ExecutionProgressSnapshot,
	ExecutionSnapshot,
	ExecutionStatus,
	FindLatestExecutionRequest,
	MetadataValueCount,
	ReplaceHostMetadataRequest,
	ReplaceHostMetadataResponse,
	ResolveStepRequest,
	ResolveStepResponse,
	ResumeLocateRequest,
	ResumeTargetResponse,
	StartExecutionRequest,
	StartExecutionResult,
	SearchExecutionsRequest,
	SearchExecutionsResponse,
	SearchMetadataRequest,
	SearchMetadataResponse,
} from '@n8n/engine';
import { mintIdentityToken, parseApprovalCallback } from '@n8n/engine';
import { InstanceSettings } from 'n8n-core';
import { OperationalError } from '@n8n/errors';
import { z } from 'zod/v3';

import type { ExecutionIdV2 } from '@/executions/execution-id';
import {
	EngineDidNotAdmitError,
	EngineRejectedWorkflowError,
	type CancelExecutionOutcome,
	type EngineDataPlaneProvider,
	type ResumeOutcome,
} from '@/services/engine-data-plane-proxy.service';

import { EngineMtls } from './engine-mtls';

/** Must match the engine's `ExecutionStatus`. */
const notCancellableDetailsSchema = z.object({
	status: z.enum(['queued', 'running', 'waiting', 'completed', 'failed', 'cancelled']),
});

/**
 * Calls the engine's HTTP API.
 *
 * The engine runs in this same process when the `engine-v2` module is enabled,
 * but the control plane still talks to it over HTTP. Keeping the seam
 * network-shaped is what lets the engine move out of the process later without
 * changing any caller.
 */
@Service()
export class EngineDataPlaneClient implements EngineDataPlaneProvider {
	private readonly http: HttpRequestClient;

	constructor(
		private readonly engineConfig: EngineConfig,
		private readonly instanceSettings: InstanceSettings,
		mtls: EngineMtls,
	) {
		this.http = mtls.requests({
			// Fixed, n8n-controlled host.
			useDefaultSsrfPolicy: 'unsafe',
			// `engineConfig.host` is a bind address, not a destination, so it is not
			// dialable. Default to loopback and let `N8N_ENGINE_BASE_URL` override
			// when the engine answers somewhere else.
			baseURL: engineConfig.baseUrl || `http://127.0.0.1:${engineConfig.port}`,
			// A factory, not a fixed value: every request gets a fresh short-lived
			// token, and `engineConfig.authSecret` is read at request time — after
			// the module generates it, which is after this constructor runs.
			headers: () => ({
				authorization: `Bearer ${mintIdentityToken(this.engineConfig.authSecret, this.caller())}`,
			}),
		});
	}

	/**
	 * In a single-tenant deployment the CP is the tenant; cloud replaces
	 * `tenantId` with a real one.
	 */
	private caller(): AuthenticatedCaller {
		const { instanceId } = this.instanceSettings;
		return { cpId: instanceId, tenantId: instanceId };
	}

	async startExecution(request: StartExecutionRequest): Promise<StartExecutionResult> {
		const response = await this.http.request<StartExecutionResult | EngineErrorResponse>({
			url: '/api/workflow-executions',
			method: 'POST',
			body: request,
			json: true,
			returnFullResponse: true,
			// Inspect the status here so engine failures map onto n8n error types
			// instead of surfacing as a generic request error.
			ignoreHttpStatusErrors: true,
			// The identity token must reach the configured data plane and nowhere
			// else. Following a redirect would forward it to whatever host the
			// response names.
			disableFollowRedirect: true,
		});

		// 3xx included: redirects are not followed, so a redirecting target is a
		// misconfiguration, not a hop. Treating it as success would parse the
		// redirect body as an execution result.
		if (response.statusCode >= 300) throw this.toError(response.statusCode, response.body);

		return response.body as StartExecutionResult;
	}

	async getExecution(
		id: ExecutionIdV2,
		options?: { includeSteps?: boolean },
	): Promise<ExecutionSnapshot | undefined> {
		const response = await this.http.request<ExecutionSnapshot | EngineErrorResponse>({
			url: `/api/workflow-executions/${encodeURIComponent(id)}`,
			method: 'GET',
			// The engine accepts only `true` or `false`.
			qs: options?.includeSteps ? { includeSteps: 'true' } : undefined,
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			disableFollowRedirect: true,
		});

		if (response.statusCode === 404) return undefined;

		if (response.statusCode >= 300) throw this.toError(response.statusCode, response.body);

		return response.body as ExecutionSnapshot;
	}

	async getExecutionProgress(id: ExecutionIdV2): Promise<ExecutionProgressSnapshot | undefined> {
		const response = await this.http.request<ExecutionProgressSnapshot | EngineErrorResponse>({
			url: `/api/workflow-executions/${encodeURIComponent(id)}/progress`,
			method: 'GET',
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			disableFollowRedirect: true,
		});

		if (response.statusCode === 404) return undefined;

		if (response.statusCode >= 300) throw this.toError(response.statusCode, response.body);

		return response.body as ExecutionProgressSnapshot;
	}

	/** Lists executions stored in the engine's data plane, matching `request`. */
	async searchExecutions(request: SearchExecutionsRequest): Promise<SearchExecutionsResponse> {
		const response = await this.http.request<SearchExecutionsResponse | EngineErrorResponse>({
			url: '/api/workflow-executions/search',
			method: 'POST',
			body: request,
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			disableFollowRedirect: true,
		});
		if (response.statusCode >= 300) throw this.toError(response.statusCode, response.body);
		return response.body as SearchExecutionsResponse;
	}

	async findLatestExecution(
		request: FindLatestExecutionRequest,
	): Promise<ExecutionSnapshot | undefined> {
		const response = await this.http.request<ExecutionSnapshot | EngineErrorResponse>({
			url: '/api/workflow-executions/search/latest',
			method: 'POST',
			body: request,
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			disableFollowRedirect: true,
		});

		if (response.statusCode === 404) return undefined;

		if (response.statusCode >= 300) throw this.toError(response.statusCode, response.body);

		return response.body as ExecutionSnapshot;
	}

	async replaceHostMetadata(
		id: ExecutionIdV2,
		values: Record<string, string[]>,
	): Promise<ExecutionMetadataEntry[] | undefined> {
		const body: ReplaceHostMetadataRequest = { values };
		const response = await this.http.request<ReplaceHostMetadataResponse | EngineErrorResponse>({
			url: `/api/workflow-executions/${encodeURIComponent(id)}/metadata/host`,
			method: 'PUT',
			body,
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			disableFollowRedirect: true,
		});

		if (response.statusCode === 404) return undefined;

		if (response.statusCode >= 300) throw this.toError(response.statusCode, response.body);

		return (response.body as ReplaceHostMetadataResponse).metadata;
	}

	async findHostMetadata(ids: ExecutionIdV2[]): Promise<ExecutionMetadataEntry[]> {
		const body: SearchMetadataRequest = { executionIds: ids, scope: 'host' };
		const response = await this.post<SearchMetadataResponse>('/metadata/search', body);
		return response.items;
	}

	async deleteHostMetadataValue(key: string, value: string): Promise<number> {
		const body: DeleteMetadataValueRequest = { scope: 'host', key, value };
		const response = await this.post<DeleteMetadataValueResponse>('/metadata/delete-value', body);
		return response.executions;
	}

	async countHostMetadataValues(key: string): Promise<MetadataValueCount[]> {
		const body: CountMetadataValuesRequest = { scope: 'host', key };
		const response = await this.post<CountMetadataValuesResponse>('/metadata/count-values', body);
		return response.counts;
	}

	/** A `POST` to the executions API that answers 200 with `T` or fails. */
	private async post<T>(path: string, body: object): Promise<T> {
		const response = await this.http.request<T | EngineErrorResponse>({
			url: `/api/workflow-executions${path}`,
			method: 'POST',
			body,
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			disableFollowRedirect: true,
		});
		if (response.statusCode >= 300) throw this.toError(response.statusCode, response.body);
		return response.body as T;
	}

	async cancelExecution(id: ExecutionIdV2): Promise<CancelExecutionOutcome | undefined> {
		const response = await this.http.request<CancelExecutionResponse | EngineErrorResponse>({
			url: `/api/workflow-executions/${encodeURIComponent(id)}/cancel`,
			method: 'POST',
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			disableFollowRedirect: true,
		});

		if (response.statusCode === 404) return undefined;

		// The engine refuses to cancel an ended execution and names its status.
		if (response.statusCode === 409) {
			return { cancelled: false, status: this.endedStatus(response.body) };
		}

		if (response.statusCode >= 300) throw this.toError(response.statusCode, response.body);

		const { finishedAt } = response.body as CancelExecutionResponse;
		return { cancelled: true, finishedAt: new Date(finishedAt) };
	}

	async locateResume(request: ResumeLocateRequest): Promise<ResumeOutcome<ResumeTargetResponse>> {
		return await this.postResume<ResumeTargetResponse>('/api/resume-requests/locate', request);
	}

	readApprovalCallback(reference: string): string | undefined {
		return parseApprovalCallback(reference)?.stepId;
	}

	async resolveStep(
		stepId: string,
		request: ResolveStepRequest,
	): Promise<ResumeOutcome<ResolveStepResponse>> {
		return await this.postResume<ResolveStepResponse>(
			`/api/step-executions/${encodeURIComponent(stepId)}/resolve`,
			request,
		);
	}

	private async postResume<T>(
		url: string,
		body: ResumeLocateRequest | ResolveStepRequest,
	): Promise<ResumeOutcome<T>> {
		const response = await this.http.request<T | EngineErrorResponse>({
			url,
			method: 'POST',
			body,
			json: true,
			returnFullResponse: true,
			ignoreHttpStatusErrors: true,
			disableFollowRedirect: true,
		});

		// A 5xx is an engine failure, not a refusal. 501 is a refusal: the engine
		// has no resume secret.
		if (response.statusCode >= 500 && response.statusCode !== 501) {
			throw this.toError(response.statusCode, response.body);
		}

		if (response.statusCode >= 300) {
			const { error } = this.parseErrorResponse(response.body);
			// The engine refuses this plane's own identity with a 401 too. Only a
			// refused resume token is an answer about the request.
			if (response.statusCode === 401 && error !== 'invalid_token') {
				throw this.toError(response.statusCode, response.body);
			}
			return { ok: false, status: response.statusCode, error: error ?? 'engine_error' };
		}

		return { ok: true, value: response.body as T };
	}

	/** The status a `not_cancellable` response names. */
	private endedStatus(body: unknown): ExecutionStatus {
		const parsed = notCancellableDetailsSchema.safeParse(this.parseErrorResponse(body).details);
		if (!parsed.success) {
			throw new OperationalError(
				'Engine refused to cancel the execution without naming its status',
			);
		}
		return parsed.data.status;
	}

	private toError(statusCode: number, body: unknown): Error {
		const { error, reason } = this.parseErrorResponse(body);
		const detail = reason ?? error;
		const suffix = detail ? `: ${detail}` : '';

		// The engine answers 400, 429 and 501 before it saves the execution.
		switch (statusCode) {
			case 400:
				return new EngineRejectedWorkflowError(`Engine rejected the workflow${suffix}`);
			case 429:
				return new EngineDidNotAdmitError(`Engine did not admit the execution${suffix}`);
			case 501:
				return new EngineRejectedWorkflowError(
					`Engine does not support this workflow yet${suffix}`,
				);
			default:
				return new OperationalError(`Engine responded with ${statusCode}${suffix}`);
		}
	}

	/**
	 * Reads the engine's error body. A non-engine failure — a proxy, a crash —
	 * may not carry that shape, so every field stays optional.
	 */
	private parseErrorResponse(body: unknown): Partial<EngineErrorResponse> {
		if (!isObjectLiteral(body)) return {};

		return body;
	}
}
