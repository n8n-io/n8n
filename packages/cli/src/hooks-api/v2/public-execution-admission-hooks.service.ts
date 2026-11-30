import { Logger } from '@n8n/backend-common';
import { NodeTypesProxy } from '@n8n/backend-services';
import { Container, Service } from '@n8n/di';
import type {
	ExecutionAdmissionContextV2,
	ExecutionAdmissionDecisionV2,
	ExecutionAdmissionHooksV2,
} from '@n8n/hooks-api';
import { type INodeTypes, type IWorkflowBase, Workflow } from 'n8n-workflow';

import { ExternalHooks } from '@/external-hooks';
import { WorkflowHookContextService } from '@/workflow-hook-context.service';

import { deepCloneAndFreeze, isPlainRecord } from './hook-security.utils';

export type ExecutionAdmissionRunContext = ExecutionAdmissionContextV2 & {
	readonly workflow?: Workflow | IWorkflowBase;
};

type AdmissionHandler = (
	context: ExecutionAdmissionContextV2,
) => Promise<ExecutionAdmissionDecisionV2>;

const DEFAULT_ADMISSION_TIMEOUT_MS = 5_000;

function isWorkflowBase(value: Workflow | IWorkflowBase): value is IWorkflowBase {
	return Array.isArray(value.nodes);
}

function isValidAdmissionDecision(decision: unknown): decision is ExecutionAdmissionDecisionV2 {
	if (!isPlainRecord(decision)) return false;
	if (decision.action === 'allow') return true;
	if (
		decision.action === 'deny' &&
		typeof decision.code === 'string' &&
		typeof decision.reason === 'string'
	) {
		return true;
	}
	return false;
}

/**
 * Control Plane registry and fail-closed runner for {@link ExecutionAdmissionHooksV2}.
 *
 * Runs as Step 4 of `ExecutionAdmissionService` (after Execution Security, Scale & Backpressure,
 * and Flags & Telemetry). Also bridges frozen v1 `workflow.preExecute` hooks when a full
 * `Workflow` instance is provided so existing extensions enforce admission on Engine v2
 * without modification.
 */
@Service()
export class PublicExecutionAdmissionHooksService implements ExecutionAdmissionHooksV2 {
	readonly version = 2;

	private static activeInstance?: WeakRef<PublicExecutionAdmissionHooksService>;

	private readonly handlers: AdmissionHandler[] = [];

	constructor(
		private readonly externalHooks: ExternalHooks,
		private readonly workflowHookContextService: WorkflowHookContextService,
		private readonly logger: Logger,
		private readonly handlerTimeoutMs = DEFAULT_ADMISSION_TIMEOUT_MS,
	) {
		PublicExecutionAdmissionHooksService.activeInstance = new WeakRef(this);
	}

	static getActiveInstance(): PublicExecutionAdmissionHooksService | undefined {
		return PublicExecutionAdmissionHooksService.activeInstance?.deref();
	}

	onPreExecute(handler: AdmissionHandler): void {
		this.handlers.push(handler);
	}

	async runPreExecute(
		context: ExecutionAdmissionRunContext,
		workflow?: Workflow | IWorkflowBase,
	): Promise<ExecutionAdmissionDecisionV2> {
		const { workflow: contextWorkflow, ...v2Context } = context;
		const bridgeWorkflow = workflow ?? contextWorkflow;

		// Bridge frozen v1 workflow.preExecute hooks first when a Workflow instance or entity is available.
		if (bridgeWorkflow) {
			try {
				let nodeTypes: INodeTypes;
				try {
					const proxy = Container.has(NodeTypesProxy) ? Container.get(NodeTypesProxy) : undefined;
					nodeTypes = proxy
						? ({
								getByName: (name: string) => {
									try {
										return proxy.getByName(name);
									} catch {
										return undefined;
									}
								},
								getByNameAndVersion: (name: string, version?: number) => {
									try {
										return proxy.getByNameAndVersion(name, version);
									} catch {
										return undefined;
									}
								},
								getKnownTypes: () => {
									try {
										return proxy.getKnownTypes();
									} catch {
										return {};
									}
								},
							} as unknown as INodeTypes)
						: ({
								getByName: () => undefined,
								getByNameAndVersion: () => undefined,
								getKnownTypes: () => ({}),
							} as unknown as INodeTypes);
				} catch {
					nodeTypes = {
						getByName: () => undefined,
						getByNameAndVersion: () => undefined,
						getKnownTypes: () => ({}),
					} as unknown as INodeTypes;
				}
				const workflowInstance = isWorkflowBase(bridgeWorkflow)
					? new Workflow({
							id: bridgeWorkflow.id,
							name: bridgeWorkflow.name,
							nodes: bridgeWorkflow.nodes,
							connections: bridgeWorkflow.connections,
							active: bridgeWorkflow.active,
							nodeTypes,
							settings: bridgeWorkflow.settings,
						})
					: bridgeWorkflow;
				await this.withTimeout(
					this.externalHooks.run('workflow.preExecute', [
						workflowInstance,
						v2Context.mode,
						this.workflowHookContextService,
						undefined,
					]),
				);
			} catch (error) {
				const reason = error instanceof Error ? error.message : 'Blocked by v1 pre-execute hook';
				this.logger.warn('Execution denied by v1 workflow.preExecute bridge', {
					executionId: v2Context.executionId,
					workflowId: v2Context.workflowId,
					reason,
				});
				return { action: 'deny', code: 'V1_PRE_EXECUTE_DENIED', reason };
			}
		}

		const handlers = [...this.handlers];
		let frozenContext: ExecutionAdmissionContextV2;
		try {
			frozenContext = deepCloneAndFreeze(v2Context);
		} catch (error) {
			const reason = error instanceof Error ? error.message : 'Failed to clone admission context';
			this.logger.error('Failed to clone admission hook context; failing closed', {
				executionId: v2Context.executionId,
				workflowId: v2Context.workflowId,
				error,
			});
			return { action: 'deny', code: 'ADMISSION_HOOK_ERROR', reason };
		}

		for (const handler of handlers) {
			try {
				const decision = await this.withTimeout(handler(frozenContext));
				if (!isValidAdmissionDecision(decision)) {
					this.logger.error('Admission hook returned malformed decision; failing closed', {
						executionId: context.executionId,
						workflowId: context.workflowId,
					});
					return {
						action: 'deny',
						code: 'ADMISSION_HOOK_INVALID_DECISION',
						reason: 'Admission hook returned a malformed decision',
					};
				}
				if (decision.action === 'deny') {
					return decision;
				}
			} catch (error) {
				const reason = error instanceof Error ? error.message : 'Admission hook failed';
				this.logger.error('Admission hook failed; failing closed', {
					executionId: context.executionId,
					workflowId: context.workflowId,
					error,
				});
				return { action: 'deny', code: 'ADMISSION_HOOK_ERROR', reason };
			}
		}

		return { action: 'allow' };
	}

	private async withTimeout<T>(promise: Promise<T>): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				promise,
				new Promise<never>((_, reject) => {
					timer = setTimeout(
						() => reject(new Error(`Admission hook timed out after ${this.handlerTimeoutMs}ms`)),
						this.handlerTimeoutMs,
					);
				}),
			]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	}
}
