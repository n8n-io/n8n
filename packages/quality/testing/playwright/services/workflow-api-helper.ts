import type { WorkflowPublicationStatus } from '@n8n/api-types';
import type { APIResponse } from '@playwright/test';
import { readFileSync } from 'fs';
import {
	isTerminalExecutionStatus,
	type IRunData,
	type IWorkflowBase,
	type ExecutionSummary,
} from 'n8n-workflow';
import { nanoid } from 'nanoid';

// Type for execution responses from the n8n API
// Couldn't find the exact type so I put these ones together

interface ExecutionListResponse extends ExecutionSummary {
	data: string;
	workflowData: IWorkflowBase;
}

import type { ApiHelpers } from './api-helper';
import {
	isEngineV2ExecutionId,
	legacyEngineRunMessage,
	ROUTED_MODES,
} from '../fixtures/engine-parity';
import { TestError } from '../Types';
import { resolveFromRoot } from '../utils/path-helper';

type WorkflowImportResult = {
	workflowId: string;
	createdWorkflow: IWorkflowBase;
	webhookPath?: string;
	webhookId?: string;
	webhookMethod?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD';
};

export class WorkflowApiHelper {
	constructor(private api: ApiHelpers) {}

	async createWorkflow(workflow: Partial<IWorkflowBase>, projectId?: string) {
		const data = this.withDefaultSettings(workflow);
		const response = await this.api.request.post('/rest/workflows', {
			data: projectId ? { ...data, projectId } : data,
		});

		if (!response.ok()) {
			throw new TestError(`Failed to create workflow: ${await response.text()}`);
		}

		const result = await response.json();
		return result.data ?? result;
	}

	/**
	 * Like {@link createWorkflow}, but returns the raw response instead of throwing
	 * on a non-2xx status — for asserting a refused create.
	 */
	async createWorkflowRaw(workflow: Partial<IWorkflowBase>, projectId: string) {
		return await this.api.request.post('/rest/workflows', {
			data: { ...this.withDefaultSettings(workflow), projectId },
		});
	}

	/** Creates a workflow in a project with optional folder placement. */
	async createInProject(
		project: string,
		options?: {
			folder?: string;
			name?: string;
		},
	): Promise<{ name: string; id: string; versionId: string }> {
		const workflowName = options?.name ?? `Test Workflow ${nanoid(8)}`;

		const workflow = this.withDefaultSettings({
			name: workflowName,
			nodes: [],
			connections: {},
			settings: {},
			active: false,
			projectId: project,
			...(options?.folder && { parentFolderId: options.folder }),
		});

		const response = await this.api.request.post('/rest/workflows', { data: workflow });

		if (!response.ok()) {
			throw new TestError(`Failed to create workflow: ${await response.text()}`);
		}

		const result = await response.json();
		const workflowData = result.data ?? result;

		return {
			name: workflowName,
			id: workflowData.id,
			versionId: workflowData.versionId,
		};
	}

	/** The stack-wide defaults win, so a spec proves parity on whatever engine the stack runs. */
	private withDefaultSettings<T extends Partial<IWorkflowBase>>(workflow: T): T {
		const defaults = this.api.options.workflowSettings;
		if (!defaults) return workflow;

		return { ...workflow, settings: { ...workflow.settings, ...defaults } };
	}

	async activate(workflowId: string, versionId: string) {
		const response = await this.api.request.post(`/rest/workflows/${workflowId}/activate`, {
			data: { versionId },
		});

		if (!response.ok()) {
			throw new TestError(`Failed to activate workflow: ${await response.text()}`);
		}
	}

	/** Like {@link activate}, but returns the raw response — for asserting a refused publish. */
	async activateRaw(workflowId: string, versionId: string): Promise<APIResponse> {
		return await this.api.request.post(`/rest/workflows/${workflowId}/activate`, {
			data: { versionId },
		});
	}

	async getPublicationStatus(workflowId: string): Promise<WorkflowPublicationStatus> {
		const response = await this.api.request.get(`/rest/workflows/${workflowId}/publication-status`);

		if (!response.ok()) {
			throw new TestError(`Failed to get workflow publication status: ${await response.text()}`);
		}

		const result = await response.json();
		return result.data ?? result;
	}

	/**
	 * Like {@link activate}, but also waits until the version is live. Activation
	 * only queues the publication: the leader registers the triggers and webhooks
	 * and writes the published version later.
	 */
	async activateAndWaitForPublication(
		workflowId: string,
		versionId: string,
		timeoutMs = 10000,
		pollIntervalMs = 250,
	): Promise<void> {
		await this.activate(workflowId, versionId);

		const deadline = Date.now() + timeoutMs;
		let publication = await this.getPublicationStatus(workflowId);
		while (publication.status !== 'published' || publication.liveVersionId !== versionId) {
			if (Date.now() >= deadline) {
				throw new TestError(
					`Workflow ${workflowId} did not publish version ${versionId} within ${timeoutMs}ms (status: ${publication.status})`,
				);
			}
			await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
			publication = await this.getPublicationStatus(workflowId);
		}
	}

	async update(
		workflowId: string,
		versionId: string,
		data: Partial<IWorkflowBase>,
	): Promise<IWorkflowBase> {
		const response = await this.api.request.patch(`/rest/workflows/${workflowId}`, {
			data: {
				...data,
				versionId,
			},
		});

		if (!response.ok()) {
			throw new TestError(`Failed to update workflow: ${await response.text()}`);
		}

		const result = await response.json();
		return result.data ?? result;
	}

	/** Triggers a manual workflow execution from a specific trigger node. */
	async runManually(workflowId: string, triggerNodeName: string): Promise<{ executionId: string }> {
		const response = await this.api.request.post(`/rest/workflows/${workflowId}/run`, {
			data: {
				triggerToStartFrom: { name: triggerNodeName },
			},
		});

		if (!response.ok()) {
			throw new TestError(`Failed to run workflow: ${await response.text()}`);
		}

		const result = await response.json();
		const run = (result.data ?? result) as { executionId: string };
		this.assertRoutedToEngine(run.executionId);
		return run;
	}

	/** Creates finished manual executions one after the other, so that their order is stable. */
	async createExecutions(
		workflowId: string,
		triggerNodeName: string,
		count: number,
	): Promise<string[]> {
		const executionIds: string[] = [];
		for (let i = 0; i < count; i++) {
			const { executionId } = await this.runManually(workflowId, triggerNodeName);
			await this.waitForExecutionById(executionId, 10_000, 50);
			executionIds.push(executionId);
		}
		return executionIds;
	}

	/** Turns a node of a saved workflow on or off. */
	async setNodeDisabled(workflowId: string, nodeName: string, disabled: boolean): Promise<void> {
		const { nodes, connections, versionId } = await this.getWorkflow(workflowId);
		await this.update(workflowId, versionId!, {
			nodes: nodes.map((node) => (node.name === nodeName ? { ...node, disabled } : node)),
			connections,
		});
	}

	/**
	 * A partial run up to `destinationNodeName`, reusing `runData` from an
	 * earlier run where it can. Checks the engine routing like {@link runManually}.
	 */
	async runToNode(
		workflowId: string,
		destinationNodeName: string,
		options: { runData?: IRunData; dirtyNodeNames?: string[] } = {},
	): Promise<{ executionId: string }> {
		const response = await this.api.request.post(`/rest/workflows/${workflowId}/run`, {
			data: {
				destinationNode: { nodeName: destinationNodeName, mode: 'inclusive' },
				...options,
			},
		});

		if (!response.ok()) {
			throw new TestError(
				`Failed to run workflow to ${destinationNodeName}: ${await response.text()}`,
			);
		}

		const result = await response.json();
		const run = (result.data ?? result) as { executionId: string };
		this.assertRoutedToEngine(run.executionId);
		return run;
	}

	/**
	 * Fails a run that the stack meant for engine v2 but the control plane kept.
	 * Without it a workflow that missed `engineType` passes on v1 and proves nothing.
	 *
	 * {@link runManually} and {@link runRaw} check on the way in. A webhook or
	 * trigger run returns no execution id, so {@link waitForExecution} and
	 * {@link waitForExecutionById} check the execution they hand back. A spec
	 * that reads no execution calls {@link assertLatestExecutionRoutedToEngine}.
	 */
	private assertRoutedToEngine(executionId: string): void {
		if (this.api.options.workflowSettings?.engineType !== 'v2') return;
		if (isEngineV2ExecutionId(executionId)) return;

		throw new TestError(legacyEngineRunMessage(executionId));
	}

	/**
	 * {@link assertRoutedToEngine} for a run the spec started outside
	 * {@link runManually}. Reads the workflow's latest execution and checks the
	 * shape of its id. A no-op on a stack without engine v2.
	 */
	async assertLatestExecutionRoutedToEngine(workflowId: string): Promise<void> {
		if (this.api.options.workflowSettings?.engineType !== 'v2') return;

		const [execution] = await this.getExecutions(workflowId, 1);
		if (!execution) {
			throw new TestError(`Workflow ${workflowId} has no execution to check the engine of`);
		}
		this.assertRoutedToEngine(execution.id);
	}

	/**
	 * Like {@link runManually}, but accepts an explicit workflow payload and
	 * returns the raw response instead of throwing — for asserting the run
	 * status or starting from a trigger with custom `workflowData`.
	 */
	async runRaw(
		workflowId: string,
		options: { workflowData?: Partial<IWorkflowBase>; triggerNodeName: string },
	): Promise<APIResponse> {
		const response = await this.api.request.post(`/rest/workflows/${workflowId}/run`, {
			data: {
				...(options.workflowData ? { workflowData: options.workflowData } : {}),
				triggerToStartFrom: { name: options.triggerNodeName },
			},
		});

		// Playwright serves the body again until the response is disposed.
		if (response.ok()) {
			const result = await response.json().catch(() => null);
			const run = (result?.data ?? result) as { executionId?: string } | null;
			if (run?.executionId !== undefined) this.assertRoutedToEngine(run.executionId);
		}

		return response;
	}

	/**
	 * Like {@link update}, but returns the raw response instead of throwing on a
	 * non-2xx status — for asserting a specific status code (e.g. the `422` from
	 * the redaction floor-enforcement guard).
	 */
	async updateRaw(
		workflowId: string,
		versionId: string,
		data: Partial<IWorkflowBase>,
	): Promise<APIResponse> {
		return await this.api.request.patch(`/rest/workflows/${workflowId}`, {
			data: { ...data, versionId },
		});
	}

	async deactivate(workflowId: string) {
		const response = await this.api.request.post(`/rest/workflows/${workflowId}/deactivate`);

		if (!response.ok()) {
			throw new TestError(`Failed to deactivate workflow: ${await response.text()}`);
		}
	}

	async archive(workflowId: string) {
		const response = await this.api.request.post(`/rest/workflows/${workflowId}/archive`);

		if (!response.ok()) {
			throw new TestError(`Failed to archive workflow: ${await response.text()}`);
		}
	}

	async delete(workflowId: string) {
		const response = await this.api.request.delete(`/rest/workflows/${workflowId}`);

		if (!response.ok()) {
			throw new TestError(`Failed to delete workflow: ${await response.text()}`);
		}
	}

	async shareWorkflow(workflowId: string, shareWithIds: string[]) {
		const response = await this.api.request.put(`/rest/workflows/${workflowId}/share`, {
			data: { shareWithIds },
		});

		if (!response.ok()) {
			throw new TestError(`Failed to share workflow: ${await response.text()}`);
		}
	}

	async getWorkflows() {
		const response = await this.api.request.get('/rest/workflows');

		if (!response.ok()) {
			throw new TestError(`Failed to get workflows: ${await response.text()}`);
		}

		const result = await response.json();
		return result.data ?? result;
	}

	async getWorkflow(workflowId: string): Promise<IWorkflowBase> {
		const response = await this.api.request.get(`/rest/workflows/${workflowId}`);

		if (!response.ok()) {
			throw new TestError(`Failed to get workflow: ${await response.text()}`);
		}

		const result = await response.json();
		return result.data ?? result;
	}

	/**
	 * Like {@link getWorkflow}, but returns the raw response instead of throwing
	 * on a non-2xx status — for asserting a specific status code (e.g. the `403`
	 * a member gets when fetching a workflow they can't access).
	 */
	async getWorkflowRaw(workflowId: string): Promise<APIResponse> {
		return await this.api.request.get(`/rest/workflows/${workflowId}`);
	}

	async transfer(workflowId: string, destinationProjectId: string) {
		const response = await this.api.request.put(`/rest/workflows/${workflowId}/transfer`, {
			data: { destinationProjectId },
		});

		if (!response.ok()) {
			throw new TestError(`Failed to transfer workflow: ${await response.text()}`);
		}
	}

	/** Like {@link transfer}, but returns the raw response — for asserting a refused transfer. */
	async transferRaw(workflowId: string, destinationProjectId: string): Promise<APIResponse> {
		return await this.api.request.put(`/rest/workflows/${workflowId}/transfer`, {
			data: { destinationProjectId },
		});
	}

	/**
	 * Set tags on a workflow via API
	 * @param workflowId - The workflow ID
	 * @param tagIds - Array of tag IDs to assign to the workflow
	 */
	async setTags(workflowId: string, tagIds: string[]): Promise<void> {
		const getResponse = await this.api.request.get(`/rest/workflows/${workflowId}`);
		if (!getResponse.ok()) {
			throw new TestError(`Failed to get workflow: ${await getResponse.text()}`);
		}
		const workflowData = await getResponse.json();
		const workflow = workflowData.data ?? workflowData;

		const response = await this.api.request.patch(`/rest/workflows/${workflowId}`, {
			data: {
				versionId: workflow.versionId,
				tags: tagIds,
			},
		});

		if (!response.ok()) {
			throw new TestError(`Failed to set workflow tags: ${await response.text()}`);
		}
	}

	/** Makes workflow unique by updating name, IDs, and webhook paths. */
	private makeWorkflowUnique(
		workflow: Partial<IWorkflowBase>,
		options?: { webhookPrefix?: string; idLength?: number },
	) {
		delete workflow.id;

		const idLength = options?.idLength ?? 12;
		const webhookPrefix = options?.webhookPrefix ?? 'test-webhook';
		const uniqueSuffix = nanoid(idLength);

		// Make workflow name unique; add a default if missing
		if (workflow.name && workflow.name.trim().length > 0) {
			workflow.name = `${workflow.name} (Test ${uniqueSuffix})`;
		} else {
			workflow.name = `Test Workflow ${uniqueSuffix}`;
		}

		// Ensure workflow is inactive by default when not specified
		workflow.active ??= false;

		// Check if workflow has webhook nodes and process them
		let webhookId: string | undefined;
		let webhookPath: string | undefined;
		let webhookMethod: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | undefined;

		if (workflow.nodes) {
			for (const node of workflow.nodes) {
				if (node.type === 'n8n-nodes-base.webhook') {
					webhookId = nanoid(idLength);
					webhookPath = `${webhookPrefix}-${webhookId}`;
					node.webhookId = webhookId;
					node.parameters.path = webhookPath;
					// Extract HTTP method from webhook node, default to GET
					webhookMethod = (node.parameters.httpMethod as typeof webhookMethod) ?? 'GET';
				}

				// Handle MCP Trigger nodes - make their paths unique
				// Note: webhookId is required for isFullPath: true webhooks to work correctly.
				// Without it, the webhook path becomes workflowId/nodeName/path instead of just path.
				if (node.type === '@n8n/n8n-nodes-langchain.mcpTrigger') {
					const mcpId = nanoid(idLength);
					const currentPath = (node.parameters.path as string) ?? 'mcp';
					node.parameters.path = `${currentPath}-${mcpId}`;
					node.webhookId = mcpId;
				}
			}
		}

		return { webhookId, webhookPath, webhookMethod, workflow };
	}

	/** Creates a workflow from definition, making it unique for testing. */
	async createWorkflowFromDefinition(
		workflow: Partial<IWorkflowBase>,
		options?: {
			webhookPrefix?: string;
			idLength?: number;
			makeUnique?: boolean;
			projectId?: string;
		},
	): Promise<WorkflowImportResult> {
		const { makeUnique = true, projectId, ...rest } = options ?? {};
		const { webhookPath, webhookId, webhookMethod } = makeUnique
			? this.makeWorkflowUnique(workflow, rest)
			: { webhookPath: undefined, webhookId: undefined, webhookMethod: undefined };
		const createdWorkflow = await this.createWorkflow(workflow, projectId);
		const workflowId: string = String(createdWorkflow.id);

		return {
			workflowId,
			createdWorkflow,
			webhookPath,
			webhookId,
			webhookMethod,
		};
	}

	/** Imports a workflow from file, making it unique for testing. */
	async importWorkflowFromFile(
		fileName: string,
		options?: {
			webhookPrefix?: string;
			idLength?: number;
			makeUnique?: boolean;
			projectId?: string;
			transform?: (workflow: Partial<IWorkflowBase>) => Partial<IWorkflowBase>;
		},
	): Promise<WorkflowImportResult> {
		const filePath = resolveFromRoot('workflows', fileName);
		const fileContent = readFileSync(filePath, 'utf8');
		let workflowDefinition = JSON.parse(fileContent) as IWorkflowBase;

		// Apply transform if provided
		if (options?.transform) {
			workflowDefinition = options.transform(workflowDefinition) as IWorkflowBase;
		}

		return await this.importWorkflowFromDefinition(workflowDefinition, options);
	}

	async importWorkflowFromDefinition(
		workflowDefinition: Partial<IWorkflowBase>,
		options?: {
			webhookPrefix?: string;
			idLength?: number;
			makeUnique?: boolean;
			projectId?: string;
		},
	): Promise<WorkflowImportResult> {
		const result = await this.createWorkflowFromDefinition(workflowDefinition, options);

		if (workflowDefinition.active) {
			await this.activate(result.workflowId, result.createdWorkflow.versionId!);
		}
		return result;
	}

	async getExecutions(workflowId?: string, limit = 20): Promise<ExecutionListResponse[]> {
		const params = new URLSearchParams();
		if (workflowId) {
			params.set('filter', JSON.stringify({ workflowId }));
		}
		params.set('limit', limit.toString());
		const response = await this.api.request.get('/rest/executions', { params });

		if (!response.ok()) {
			throw new TestError(`Failed to get executions: ${await response.text()}`);
		}

		const result = await response.json();

		if (Array.isArray(result)) return result;
		if (result.data?.results) return result.data.results;
		if (result.data) return result.data;

		return [];
	}

	async getExecution(
		executionId: string,
		options?: { redactExecutionData?: boolean },
	): Promise<ExecutionListResponse> {
		const response = await this.getExecutionRaw(executionId, options);

		if (!response.ok()) {
			throw new TestError(`Failed to get execution: ${await response.text()}`);
		}

		const result = await response.json();
		return result.data ?? result;
	}

	/**
	 * Polls one execution by id until it settles. {@link waitForExecution} watches
	 * the list for a row that was not there before and matches it by mode, which
	 * needs the list to page and order the way it expects. This takes the id the
	 * run already returned, so nothing about the list can mislead it.
	 */
	async waitForExecutionById(
		executionId: string,
		timeoutMs = 10000,
		pollIntervalMs = 250,
	): Promise<ExecutionListResponse> {
		const deadline = Date.now() + timeoutMs;

		let execution = this.routedExecution(await this.getExecution(executionId));
		while (!isTerminalExecutionStatus(execution.status)) {
			// Stryker disable next-line EqualityOperator: `>` differs only on the exact
			// deadline millisecond, which costs fake timers to reach and proves nothing.
			if (Date.now() >= deadline) {
				throw new TestError(
					`Execution ${executionId} did not settle within ${timeoutMs}ms (status: ${execution.status})`,
				);
			}
			await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
			execution = await this.getExecution(executionId);
		}

		return execution;
	}

	/** Stops a running or waiting execution and returns the stopped execution summary. */
	async stopExecution(executionId: string): Promise<ExecutionListResponse> {
		const response = await this.api.request.post(`/rest/executions/${executionId}/stop`);

		if (!response.ok()) {
			throw new TestError(`Failed to stop execution: ${await response.text()}`);
		}

		const result = await response.json();
		return result.data ?? result;
	}

	/**
	 * Like {@link getExecution}, but returns the raw response instead of throwing
	 * on a non-2xx status — for asserting a specific status code (e.g. the `403`
	 * from the `execution:reveal` scope guard on `?redactExecutionData=false`).
	 */
	async getExecutionRaw(
		executionId: string,
		options?: { redactExecutionData?: boolean },
	): Promise<APIResponse> {
		const params = new URLSearchParams();
		if (options?.redactExecutionData !== undefined) {
			params.set('redactExecutionData', String(options.redactExecutionData));
		}
		return await this.api.request.get(`/rest/executions/${executionId}`, { params });
	}

	async waitForExecution(
		workflowId: string,
		timeoutMs = 10000,
		mode: 'manual' | 'webhook' | 'trigger' | 'integrated' = 'webhook',
	): Promise<ExecutionListResponse> {
		const initialExecutions = await this.getExecutions(workflowId, 50);
		const initialCount = initialExecutions.length;
		const startTime = Date.now();

		while (Date.now() - startTime < timeoutMs) {
			const executions = await this.getExecutions(workflowId, 50);

			if (executions.length > initialCount) {
				for (const execution of executions.slice(0, executions.length - initialCount)) {
					const isCompleted = execution.status === 'success' || execution.status === 'error';
					const isCorrectWorkflow = execution.workflowId === workflowId;
					const isCorrectMode = execution.mode === mode;
					if (isCompleted && isCorrectWorkflow && isCorrectMode) {
						return this.routedExecution(execution);
					}
				}
			}

			for (const execution of executions) {
				const isCompleted = execution.status === 'success' || execution.status === 'error';
				const isCorrectWorkflow = execution.workflowId === workflowId;
				const isCorrectMode = execution.mode === mode;
				if (isCompleted && isCorrectWorkflow && isCorrectMode) {
					const executionTime = new Date(
						execution.startedAt ?? execution.createdAt ?? Date.now(),
					).getTime();
					if (executionTime >= startTime - 5000) {
						return this.routedExecution(execution);
					}
				}
			}

			await new Promise((resolve) => setTimeout(resolve, 200));
		}

		throw new TestError(`Execution did not complete within ${timeoutMs}ms`);
	}

	/**
	 * Only a run the dispatcher routes has to carry an engine v2 id. A
	 * sub-workflow runs in `integrated` mode, which stays on the legacy engine.
	 */
	private routedExecution(execution: ExecutionListResponse): ExecutionListResponse {
		if (ROUTED_MODES.has(execution.mode)) this.assertRoutedToEngine(execution.id);
		return execution;
	}

	/** Waits for a workflow execution to reach a specific status. */
	async waitForWorkflowStatus(
		workflowId: string,
		expectedStatus: string,
		timeoutMs = 5000,
	): Promise<ExecutionListResponse> {
		const startTime = Date.now();

		while (Date.now() - startTime < timeoutMs) {
			const executions = await this.getExecutions(workflowId);
			const execution = executions.find((e) => e.workflowId === workflowId);

			if (execution?.status === expectedStatus) {
				return execution;
			}

			await new Promise((resolve) => setTimeout(resolve, 200));
		}

		throw new TestError(
			`Workflow ${workflowId} did not reach status '${expectedStatus}' within ${timeoutMs}ms`,
		);
	}
}
