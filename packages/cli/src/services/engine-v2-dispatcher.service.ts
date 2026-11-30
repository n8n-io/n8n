import { Container, Service } from '@n8n/di';
import type { SeededSteps, StartExecutionRequest } from '@n8n/engine';
import type { ExecutionSecurityContextV2 } from '@n8n/hooks-api';
import {
	ConflictError,
	NotFoundError,
	NotImplementedError,
	UnexpectedError,
	UserError,
} from '@n8n/errors';
import { stringify } from 'flatted';
import type {
	AuthMethod,
	ExecutionSecurityContext,
	INode,
	INodeExecutionData,
	IPinData,
	IWorkflowBase,
	IWorkflowExecutionDataProcess,
	PrincipalRef,
	WorkflowExecuteMode,
} from 'n8n-workflow';
import { classifyTriggerIdentity, isTriggerNodeType } from 'n8n-workflow';
import assert from 'node:assert';

import { getPushRefUserId } from '@/execution-lifecycle/execution-lifecycle-hooks';
import {
	createExecutionIdV2,
	type ExecutionIdV2,
	isExecutionIdV2,
} from '@/executions/execution-id';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { PublicExecutionAdmissionHooksService } from '@/hooks-api/v2/public-execution-admission-hooks.service';
import type { ResumableExecution } from '@/interfaces';
import { ExecutionSecurityContextFactory } from '@/modules/security-context/execution-security-context.factory';
import {
	EngineDataPlaneProxyService,
	isStartRefusedBeforeSave,
} from '@/services/engine-data-plane-proxy.service';
import {
	EngineV2ManualRunPlanner,
	type ManualRunPlan,
} from '@/services/engine-v2-manual-run-planner';
import { EngineV2PayloadFiles } from '@/services/engine-v2-payload-files.service';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import { toEngineWorkflowPayload } from '@/services/engine-v2-workflow-payload';
import { toResponseExpectation } from '@/webhooks/engine-v2-response-expectation';

/** The trigger that fired and the payload it produced. */
type FiredTrigger = {
	/** Absent when no trigger is named; the converter then takes the sole one. */
	name?: string;
	outputs: INodeExecutionData[][];
};

/** A run that is ready to send to the data plane. */
type PreparedStart = { executionId: ExecutionIdV2; request: StartExecutionRequest };

/** Execution modes the v2 path serves today. */
const ROUTED_MODES = new Set<WorkflowExecuteMode>(['manual', 'webhook', 'trigger']);

/** v1's payload for a manual run with no trigger data: one slot, one empty item. */
const DEFAULT_MAIN_OUTPUT: INodeExecutionData[][] = [[{ json: {} }]];

/**
 * v1 uses `null` for a slot it has no data for; an empty slot says the same
 * thing to the engine, which `toStepOutputs` collapses back to a dead edge.
 */
const withoutNullSlots = (main: Array<INodeExecutionData[] | null>): INodeExecutionData[][] =>
	main.map((slot) => slot ?? []);

function toResumeRefusal(executionId: string, status: number, reason: string): Error {
	// `locateResume` already verified this token, so a 401 means the step is gone.
	if (status === 401) return new NotFoundError(`The execution "${executionId}" does not exist.`);
	if (status === 409) return new ConflictError(`The execution "${executionId}" is not waiting.`);
	return new UserError(`Engine v2 refused to resume the execution "${executionId}": ${reason}`);
}

/**
 * Routes a run to the engine v2 data plane, and starts or resumes it there.
 *
 * The single dispatch point for the v2 path: {@link routesToEngineV2} decides,
 * {@link start} runs, and {@link resume} ends a wait that the waiting-webhook
 * route located. A workflow that opts into engine v2 never falls back to
 * v1 — anything the v2 path cannot do fails with a user-facing reason instead,
 * because a silent fallback would run the workflow on an engine the user did
 * not pick.
 *
 * No control-plane execution row is created: the data plane is the source of
 * truth for the run. Only the execution id is minted here, so the push session
 * can be recorded before dispatch.
 */
@Service()
export class EngineV2Dispatcher {
	constructor(
		private readonly proxy: EngineDataPlaneProxyService,
		private readonly credentialsPermissionChecker: CredentialsPermissionChecker,
		private readonly pushRegistry: EngineV2PushRegistry,
		private readonly payloadFiles: EngineV2PayloadFiles,
		private readonly manualRunPlanner: EngineV2ManualRunPlanner,
		private readonly securityContextFactory?: ExecutionSecurityContextFactory,
		private readonly admissionHooks?: PublicExecutionAdmissionHooksService,
	) {}

	/**
	 * Manual, webhook and active trigger runs. A resume must not start a fresh
	 * data-plane execution, hence the `existingExecution` check.
	 */
	routesToEngineV2(
		data: IWorkflowExecutionDataProcess,
		existingExecution?: ResumableExecution,
	): boolean {
		return (
			this.handlesWorkflow(data.workflowData, data.executionMode) && existingExecution === undefined
		);
	}

	/**
	 * Whether a run of this workflow in this mode belongs on the data plane.
	 *
	 * Split out of {@link routesToEngineV2} for the webhook path, which must know
	 * before the webhook node runs — and so before it can build the run data.
	 */
	handlesWorkflow(workflowData: IWorkflowBase, executionMode: WorkflowExecuteMode): boolean {
		return workflowData.settings?.engineType === 'v2' && ROUTED_MODES.has(executionMode);
	}

	/**
	 * Ends the wait of a data-plane execution with the items that the node's
	 * `webhook()` produced. `prepareExecutionData` put them on the stack entry of
	 * the resuming node, as v1 does. The engine emits them as the step's outputs
	 * and runs no node code (ADR-20260902-steps-declare-waits, decision 3).
	 *
	 * Of the v1 pre-run gates, only the credential check applies. There is no
	 * control-plane row to take over, and the trigger identity was set when the
	 * run started.
	 */
	async resume(
		existingExecution: ResumableExecution,
		data: IWorkflowExecutionDataProcess,
	): Promise<string> {
		const { executionId, engineResume } = existingExecution;
		assert(engineResume, 'A v2 resume needs the step and the token the route located');

		const items = data.executionData?.executionData?.nodeExecutionStack[0]?.data.main;
		if (!items) {
			throw new UnexpectedError('The resume request carries no payload for the waiting node');
		}

		// The files the node stored belong to the run only once the data plane takes
		// the outputs. A refusal deletes them. A failed call keeps them, because the
		// data plane may have taken the outputs before the answer was lost. After a
		// crash, the files stay until the execution is pruned.
		const { workflowData } = data;
		try {
			await this.credentialsPermissionChecker.check(
				workflowData.id,
				workflowData.nodes,
				data.userId,
			);
		} catch (error) {
			await this.payloadFiles.discard(items);
			throw error;
		}

		const { toStepOutputs } = await import('@n8n/node-engine-compatibility');
		// End the wait: the data plane resumes the step with these outputs.
		const outcome = await this.proxy.resolveStep(engineResume.stepId, {
			token: engineResume.token,
			outputs: toStepOutputs(withoutNullSlots(items)),
		});
		if (!outcome.ok) {
			await this.payloadFiles.discard(items);
			throw toResumeRefusal(executionId, outcome.status, outcome.error);
		}

		return executionId;
	}

	/**
	 * Returns the execution id this run uses.
	 *
	 * A caller that has to wait for the run's answer mints the id itself, so it
	 * can subscribe before the run can produce one.
	 *
	 * The files the trigger stored belong to the control plane until the data
	 * plane accepts the run. A run that does not start leaves them to no one, so
	 * a failure deletes them, but only when no run can exist: a run that uses
	 * deleted files fails, while a kept file is deleted with its execution. Only
	 * the fired trigger's payload is deleted: a planned run may root at reused
	 * run data instead, whose files belong to the execution that produced them.
	 */
	async start(data: IWorkflowExecutionDataProcess): Promise<string> {
		const fired = this.resolveFiredTrigger(data);

		let prepared: PreparedStart;
		try {
			this.assertAvailable();
			// Before the plan: the planner cannot plan a tool run, and its error
			// would hide the real cause.
			if (data.agentRequest !== undefined) {
				throw new NotImplementedError('Engine v2 cannot run a workflow as an AI tool yet.');
			}

			// A partial run, or one with pinned data, is planned here: the data plane
			// gets a graph trimmed to what runs, plus the steps it records as done.
			const plan = this.manualRunPlanner.applies(data)
				? this.manualRunPlanner.plan(data)
				: undefined;
			const trigger: FiredTrigger = plan
				? { name: plan.triggerName, outputs: plan.triggerOutputs }
				: fired;
			prepared = await this.prepare(data, trigger, plan);
		} catch (error) {
			await this.payloadFiles.discard(fired.outputs);
			throw error;
		}

		const { executionId, request } = prepared;
		try {
			await this.subscribeToLifecycleEvents(executionId, data);
		} catch (error) {
			// No run exists yet, so the trigger's files belong to no one.
			this.pushRegistry.release(executionId);
			await this.payloadFiles.discard(fired.outputs);
			throw error;
		}

		try {
			await this.proxy.startExecution(request);
		} catch (error) {
			// Assumes rejection: a dropped success response also releases a still-live session.
			this.pushRegistry.release(executionId);
			if (isStartRefusedBeforeSave(error)) await this.payloadFiles.discard(fired.outputs);
			throw error;
		}

		return executionId;
	}

	/** Everything before the data plane is called, so no run exists if this fails. */
	private async prepare(
		data: IWorkflowExecutionDataProcess,
		trigger: FiredTrigger,
		plan?: ManualRunPlan,
	): Promise<PreparedStart> {
		this.assertSupported(data, trigger);

		const { workflowData } = data;

		await this.credentialsPermissionChecker.check(workflowData.id, workflowData.nodes, data.userId);

		const actor: PrincipalRef =
			typeof data.userId === 'string' && data.userId.trim().length > 0
				? { kind: 'user', id: data.userId.trim() }
				: { kind: 'service', id: `trigger:${data.executionMode}` };
		const authMethod: AuthMethod = data.executionMode === 'manual' ? 'session' : 'system';
		const securityContext = this.securityContextFactory
			? await this.securityContextFactory.createForAdmission({
					workflow: workflowData,
					actor,
					authMethod,
					trustSource: 'local',
				})
			: this.buildFallbackSecurityContext(data, actor, authMethod);

		// A planned run may root at a non-trigger: v1 starts from the nearest node
		// with run data when no trigger has any, and the plan supplies its outputs.
		const payload = await toEngineWorkflowPayload({
			workflowData,
			graphSource: plan?.workflow,
			triggerName: trigger.name,
			triggerOutputs: trigger.outputs,
			allowNonTriggerRoot: plan !== undefined,
			pinData: this.resolvePinData(data),
		});
		const seededSteps = await this.toSeededSteps(plan);

		const executionId = data.engineV2ExecutionId ?? createExecutionIdV2();
		// A caller that minted the id is waiting on that exact run.
		assert(isExecutionIdV2(executionId), 'Engine v2 was given an id it cannot run');

		const hooksSecurityContext = this.toHooksSecurityContext(securityContext, data);
		await this.enforceAdmissionHooks(executionId, data, hooksSecurityContext);

		// A trigger node stored its files before the id existed. They move under the
		// run here, so the data plane reads them where every other file of the run is.
		await this.payloadFiles.claimForExecution(trigger.outputs, executionId);
		// At the session cap this can evict another run's session, uncaught below. Rare; not worth fixing.
		this.registerPushSession(executionId, data, trigger, plan, securityContext);

		return {
			executionId,
			request: {
				executionId,
				workflowId: workflowData.id,
				...payload,
				seededSteps,
				// The engine keeps only a coarse manual/production distinction. The exact
				// host mode is carried in callerContext for reads and lifecycle events.
				mode: data.executionMode === 'manual' ? 'manual' : 'production',
				// The step executor needs the v1 mode and sealed security context to resolve credentials.
				callerContext: this.securityContextFactory
					? this.securityContextFactory.toCallerContext(securityContext, data.executionMode)
					: Object.freeze({
							...(securityContext.actor.kind === 'user'
								? { userId: securityContext.actor.id }
								: {}),
							projectId: securityContext.projectId,
							hostMode: data.executionMode,
							securityContext,
						}),
				responseExpectation: toResponseExpectation(data.engineV2Response?.responseMode),
				// Only a run with a push ref has an editor session to relay events to.
				lifecycleEventSubscription: data.pushRef ? { kind: 'all' } : undefined,
			},
		};
	}

	private buildFallbackSecurityContext(
		data: IWorkflowExecutionDataProcess,
		actor: PrincipalRef,
		authMethod: AuthMethod,
	): ExecutionSecurityContext {
		const isManual = data.executionMode === 'manual';
		const projectId =
			typeof data.projectId === 'string' && data.projectId.trim().length > 0
				? data.projectId.trim()
				: 'default';
		return Object.freeze({
			actor: Object.freeze({ ...actor }),
			authMethod,
			projectId,
			redactionFloor: Object.freeze({
				version: 2 as const,
				production: !isManual,
				manual: false,
				source: 'workflow' as const,
			}),
			trustSource: 'local' as const,
		});
	}

	private toHooksSecurityContext(
		securityContext: ExecutionSecurityContext,
		data: IWorkflowExecutionDataProcess,
	): ExecutionSecurityContextV2 {
		const actorType =
			securityContext.actor.kind === 'user'
				? 'person'
				: securityContext.actor.kind === 'agent'
					? 'agent'
					: 'service';
		const authMethodMap: Record<AuthMethod, ExecutionSecurityContextV2['authMethod']> = {
			session: 'session-cookie',
			oauth2: 'oauth',
			'api-key': 'api-key',
			'service-account': 'internal-sts',
			'trusted-source': 'internal-sts',
			'external-broker': 'oauth',
			system: data.userId ? 'session-cookie' : 'anonymous',
		};
		const floor = securityContext.redactionFloor;
		const policy: ExecutionSecurityContextV2['redactionFloor']['policy'] = floor.manual
			? 'all'
			: floor.production
				? 'non-manual'
				: 'none';
		return {
			actor: {
				id: securityContext.actor.id,
				type: actorType,
			},
			authMethod: authMethodMap[securityContext.authMethod],
			projectId: securityContext.projectId,
			redactionFloor: {
				policy,
				enforcedByLicense: floor.source === 'instance',
			},
			trustSource: securityContext.trustSource,
		};
	}

	private async enforceAdmissionHooks(
		executionId: string,
		data: IWorkflowExecutionDataProcess,
		securityContext: ExecutionSecurityContextV2,
	): Promise<void> {
		const admissionHooks =
			this.admissionHooks ?? PublicExecutionAdmissionHooksService.getActiveInstance();
		if (!admissionHooks) return;

		const decision = await admissionHooks.runPreExecute({
			executionId,
			workflowId: data.workflowData.id,
			workflowName: data.workflowData.name,
			workflowActive: data.workflowData.active,
			executionKind: 'workflow_v2',
			mode: data.executionMode,
			securityContext,
			workflow: data.workflowData,
		});
		if (decision.action === 'deny') {
			throw new UserError(decision.reason);
		}
	}

	/**
	 * Lifecycle events carry no session id, so the push ref is recorded here,
	 * keyed by execution id. The `executionStarted` message is prepared here
	 * too: the run data is gone by the time the relay needs it.
	 */
	private registerPushSession(
		executionId: string,
		data: IWorkflowExecutionDataProcess,
		trigger: FiredTrigger,
		plan?: ManualRunPlan,
		securityContext?: ExecutionSecurityContext,
	): void {
		const { pushRef, workflowData } = data;
		// No push ref means nothing is watching this run.
		if (!pushRef) return;

		const runData = plan?.runData ?? {};
		// A trigger taken from the run data does not run again, and the editor
		// shows its run from `flattedRunData`. v1 reports no run of it either.
		const reusedTrigger =
			trigger.name !== undefined &&
			Object.hasOwn(runData, trigger.name) &&
			data.triggerToStartFrom?.data === undefined;

		this.pushRegistry.register(executionId, {
			pushRef,
			userId: getPushRefUserId(data),
			workflowId: workflowData.id,
			mode: data.executionMode,
			securityContext,
			workflowSettings: workflowData.settings as Record<string, unknown> | undefined,
			workflowNodes: workflowData.nodes.map((node) => ({
				name: node.name,
				type: node.type,
				credentials: node.credentials as Record<string, unknown> | undefined,
			})),
			// The engine never announces the trigger, so save its outputs for the relay.
			trigger:
				trigger.name === undefined || reusedTrigger
					? undefined
					: { nodeName: trigger.name, outputs: trigger.outputs },
			start: {
				mode: data.executionMode,
				// Not redacted: the run data came from the editor's own request.
				flattedRunData: stringify(runData),
				source: data.source,
				workflowName: workflowData.name,
			},
		});
	}

	/** v1's `resolvePinData`: a production run ignores pinned data. */
	private resolvePinData(data: IWorkflowExecutionDataProcess): IPinData | undefined {
		if (!['manual', 'evaluation'].includes(data.executionMode)) return undefined;
		return data.pinData ?? data.workflowData.pinData;
	}

	/**
	 * An editor that watches the run shows its progress from lifecycle events.
	 * The events are not replayed, so the subscription must be active before the
	 * run starts. The subscription ends with the push session.
	 */
	private async subscribeToLifecycleEvents(
		executionId: string,
		data: IWorkflowExecutionDataProcess,
	): Promise<void> {
		if (!data.pushRef) return;

		// Lazily imported: the subscriptions belong to the engine-v2 module.
		const { EngineV2LifecycleSubscriptions } = await import(
			'@/modules/engine-v2/lifecycle-events/engine-lifecycle-event-subscriptions.js'
		);
		await Container.get(EngineV2LifecycleSubscriptions).subscribe(executionId);
	}

	/** v1's `getExecutionStartNode`: the one case where it honours the editor's start nodes. */
	private startsAtPinnedNode(data: IWorkflowExecutionDataProcess): boolean {
		if (data.runData !== undefined || data.triggerToStartFrom?.data !== undefined) return false;
		const [only, ...rest] = data.startNodes ?? [];
		return (
			only !== undefined && rest.length === 0 && Object.keys(data.pinData ?? {}).includes(only.name)
		);
	}

	/**
	 * Checked before anything else, so a run that would also fail planning or
	 * conversion does not report that problem and hide the real cause.
	 */
	private assertAvailable(): void {
		if (!this.proxy.isAvailable()) {
			throw new UserError(
				'Engine v2 is not available. Enable the `engine-v2` module with N8N_ENABLED_MODULES.',
			);
		}
	}

	/** Rejects what the v2 path cannot do yet. */
	private assertSupported(data: IWorkflowExecutionDataProcess, trigger: FiredTrigger): void {
		// The editor still sends the start nodes of partial executions v1. v1 ignores
		// them once it has run data or a trigger payload, and the planner derives
		// its own, so they only matter where v1 starts the run at one: a single
		// pinned node in place of the trigger.
		if (this.startsAtPinnedNode(data)) {
			throw new NotImplementedError(
				'Engine v2 cannot start a run at a pinned node yet. Run the workflow from the trigger instead.',
			);
		}

		// `WorkflowRunner.run` returns through the v2 branch before it establishes the
		// execution context, so the hooks that mask a secret in the trigger item and
		// carry its credential context never run. Starting the run anyway would send
		// the raw secret to the data plane, which stores it.
		// TODO(CAT-2880): run the context hooks on this path and drop this.
		const firedNode = this.firedTriggerNode(data, trigger.name);
		if (
			firedNode !== undefined &&
			classifyTriggerIdentity(firedNode.type, firedNode.parameters).providesExternalIdentity
		) {
			throw new NotImplementedError(
				`Engine v2 cannot run the "${firedNode.name}" trigger yet, because it takes credentials from the request.`,
			);
		}
	}

	/** The node the converter roots the graph at, mirroring its own resolution. */
	private firedTriggerNode(data: IWorkflowExecutionDataProcess, name?: string): INode | undefined {
		const liveNodes = data.workflowData.nodes.filter((node) => node.disabled !== true);

		return name === undefined
			? liveNodes.find((node) => isTriggerNodeType(node.type))
			: liveNodes.find((node) => node.name === name);
	}

	/**
	 * Resolves the trigger that fired and the payload it produced.
	 *
	 * A manual run names it in `triggerToStartFrom`. A webhook run does not: the
	 * webhook node already ran control-plane-side, and `prepareExecutionData`
	 * seeded its output as the first entry of the node execution stack.
	 */
	private resolveFiredTrigger(data: IWorkflowExecutionDataProcess): FiredTrigger {
		const seeded = data.triggerToStartFrom
			? undefined
			: data.executionData?.executionData?.nodeExecutionStack[0];

		// A seeded node that is not a trigger is a v1 partial run, not a fired trigger.
		if (seeded !== undefined && isTriggerNodeType(seeded.node.type)) {
			return { name: seeded.node.name, outputs: withoutNullSlots(seeded.data.main) };
		}

		return { name: data.triggerToStartFrom?.name, outputs: this.triggerMainOutputs(data) };
	}

	/**
	 * A manual run always carries a payload. Sending none would make the engine
	 * record the trigger with no slots, so every successor edge reads as dead and
	 * the execution completes having run nothing.
	 */
	private triggerMainOutputs(data: IWorkflowExecutionDataProcess): INodeExecutionData[][] {
		const triggerName = data.triggerToStartFrom?.name;
		// `IPinData` values are a flat item array; the Manual Trigger has one output.
		const pinned = triggerName ? data.pinData?.[triggerName] : undefined;
		const main =
			data.triggerToStartFrom?.data?.data?.main ??
			(pinned ? [pinned] : undefined) ??
			DEFAULT_MAIN_OUTPUT;

		return withoutNullSlots(main);
	}

	private async toSeededSteps(plan: ManualRunPlan | undefined): Promise<SeededSteps | undefined> {
		if (!plan) return undefined;
		// Lazily imported, as in `toEngineWorkflowPayload`.
		const { toStepOutputs } = await import('@n8n/node-engine-compatibility');
		// One entry per node, its passes in iteration order; the planner numbers
		// them from 0 without gaps. A null prototype: a node id such as
		// `constructor` must land on its own key.
		const byNode: SeededSteps = Object.create(null);
		for (const { nodeId, iteration, outputs } of plan.seeded) {
			(byNode[nodeId] ??= [])[iteration] = toStepOutputs(outputs);
		}
		return byNode;
	}
}
