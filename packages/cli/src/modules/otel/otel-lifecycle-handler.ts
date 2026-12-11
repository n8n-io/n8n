import { isGenAiAttributeKey } from '@n8n/ai-utilities/gen-ai';
import { LicenseState, Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import { WorkflowRepository, type Project } from '@n8n/db';
import { OnLifecycleEvent, OnPubSubEvent } from '@n8n/decorators';
import type {
	WorkflowExecuteBeforeContext,
	WorkflowExecuteAfterContext,
	WorkflowExecuteResumeContext,
	NodeExecuteBeforeContext,
	NodeExecuteAfterContext,
} from '@n8n/decorators';
import { Service } from '@n8n/di';
import { getChildNodes } from 'n8n-workflow';
import type { ICustomTelemetryTag, IWorkflowBase, WorkflowExecuteMode } from 'n8n-workflow';

import type { RelayEventMap } from '@/events/maps/relay.event-map';

import { toExecutionIdentity } from './execution-identity';
import { ExecutionLevelTracer } from './execution-level-tracer';
import { buildNodeGenAiAttributes } from './gen-ai-attributes';
import type { CustomAttributes, ProjectContext } from './execution-level-tracer.types';
import { OtelSettingsService } from './otel-settings.service';
import { OtelCustomAttributesConfig } from './otel.config';
import { OtelService } from './otel.service';
import { TraceContextService } from './tracing-context';
import { OwnershipService } from '../../services/ownership.service';

const isCustomTelemetryTag = (value: unknown): value is ICustomTelemetryTag =>
	typeof value === 'object' &&
	value !== null &&
	!Array.isArray(value) &&
	'key' in value &&
	'value' in value &&
	typeof value.key === 'string' &&
	typeof value.value === 'string';

const getCustomTelemetryTags = (value: unknown): ICustomTelemetryTag[] | undefined => {
	if (Array.isArray(value)) return value.filter(isCustomTelemetryTag);
	if (typeof value !== 'object' || value === null || !('tag' in value)) {
		return undefined;
	}

	const { tag } = value;
	return Array.isArray(tag) ? tag.filter(isCustomTelemetryTag) : undefined;
};

function getCallerNodeName(ctx: NodeExecuteBeforeContext): string | undefined {
	const previousNode = ctx.taskData.source[0]?.previousNode;
	if (!previousNode) return undefined;

	const connectedNodes = getChildNodes(ctx.workflow.connections, ctx.nodeName, 'ALL_NON_MAIN', 1);
	return connectedNodes.includes(previousNode) ? previousNode : undefined;
}

@Service()
export class OtelLifecycleHandler {
	constructor(
		private readonly tracer: ExecutionLevelTracer,
		private readonly traceContextService: TraceContextService,
		private readonly otelService: OtelService,
		private readonly otelSettingsService: OtelSettingsService,
		private readonly ownershipService: OwnershipService,
		private readonly workflowRepository: WorkflowRepository,
		private readonly logger: Logger,
		private readonly licenseState: LicenseState,
		private readonly eventService: EventService,
		private readonly customAttributesConfig: OtelCustomAttributesConfig,
	) {}

	init() {
		this.eventService.on(
			'execution-crashed',
			async (event) => await this.onExecutionCrashed(event),
		);
	}

	@OnPubSubEvent('reload-otel-config')
	@OnPubSubEvent('pubsub-reconnected')
	async onReloadOtelConfig(): Promise<void> {
		await this.otelService.reloadSettings();
	}

	private shouldTrace(ctx: { type: string; mode: WorkflowExecuteMode }): boolean {
		const { enabled, productionExecutionsOnly, includeNodeSpans } =
			this.otelSettingsService.getSettings();
		if (!enabled) return false;
		if (productionExecutionsOnly && ctx.mode === 'manual') return false;
		if ((ctx.type === 'nodeExecuteBefore' || ctx.type === 'nodeExecuteAfter') && !includeNodeSpans)
			return false;
		return true;
	}

	@OnLifecycleEvent('workflowExecuteBefore')
	async onWorkflowStart(ctx: WorkflowExecuteBeforeContext): Promise<void> {
		if (!this.shouldTrace(ctx)) return;

		const parentExecutionId = ctx.executionData?.parentExecution?.executionId;
		const tracingContext = parentExecutionId
			? // Set for sub-workflows and error workflows to link their spans to the parent
				await this.traceContextService.get(parentExecutionId)
			: // This will return "null" if there is no traceparent header in the trigger node. (e.g. webhook)
				await this.traceContextService.get(ctx.executionId);

		const project = await this.ownershipService
			.getWorkflowProjectCached(ctx.workflow.id)
			.catch((error: unknown) => {
				this.logger.warn('Failed to fetch project for OTEL span', {
					workflowId: ctx.workflow.id,
					executionId: ctx.executionId,
					error: error instanceof Error ? error.message : String(error),
				});
				return undefined;
			});

		// In queue mode, main runs this hook, not the resume hook, when a waiting execution resumes.
		const savedIdentity = parentExecutionId
			? undefined
			: toExecutionIdentity(tracingContext?.identity);

		const spanContext = this.tracer.startWorkflow({
			executionId: ctx.executionId,
			tracingContext,
			savedIdentity,
			emitStartSpan: this.otelSettingsService.getSettings().emitWorkflowStartSpan,
			instance: this.buildInstanceContext(),
			project: this.buildProjectContext(project),
			workflow: {
				id: ctx.workflow.id,
				name: savedIdentity
					? await this.getCurrentWorkflowName(ctx.workflow, ctx.executionId)
					: ctx.workflow.name,
				versionId: ctx.workflow.versionId,
				nodeCount: ctx.workflow.nodes.length,
				customAttributes: this.buildWorkflowCustomAttributes(
					ctx.workflow.settings?.customTelemetryTags,
				),
			},
		});

		// Given we have now started a "workflow" we should persist the traceparent - it will change the
		// "parent-id" part of the traceparent header when we start the `workflow`
		await this.traceContextService.persist(ctx.executionId, spanContext);
	}

	@OnLifecycleEvent('workflowExecuteResume')
	async onWorkflowResume(ctx: WorkflowExecuteResumeContext): Promise<void> {
		if (!this.shouldTrace(ctx)) return;

		const previousWorkflowExecution = await this.traceContextService.get(ctx.executionId);

		const project = await this.ownershipService
			.getWorkflowProjectCached(ctx.workflow.id)
			.catch((error: unknown) => {
				this.logger.warn('Failed to fetch project for OTEL span', {
					workflowId: ctx.workflow.id,
					executionId: ctx.executionId,
					error: error instanceof Error ? error.message : String(error),
				});
				return undefined;
			});

		const spanContext = this.tracer.startWorkflow({
			executionId: ctx.executionId,
			// Parent keeps the execution in one trace; the link is kept for consumers of
			// `n8n.continuation.reason`.
			tracingContext: previousWorkflowExecution,
			linkTo: previousWorkflowExecution,
			savedIdentity: toExecutionIdentity(previousWorkflowExecution?.identity),
			emitStartSpan: this.otelSettingsService.getSettings().emitWorkflowStartSpan,
			instance: this.buildInstanceContext(),
			project: this.buildProjectContext(project),
			workflow: {
				id: ctx.workflow.id,
				name: await this.getCurrentWorkflowName(ctx.workflow, ctx.executionId),
				versionId: ctx.workflow.versionId,
				nodeCount: ctx.workflow.nodes.length,
				customAttributes: this.buildWorkflowCustomAttributes(
					ctx.workflow.settings?.customTelemetryTags,
				),
			},
		});

		// A second wait must parent on this segment, not on the origin.
		await this.traceContextService.persist(ctx.executionId, spanContext);
	}

	@OnLifecycleEvent('workflowExecuteAfter')
	onWorkflowEnd(ctx: WorkflowExecuteAfterContext): void {
		this.tracer.endWorkflow({
			executionId: ctx.executionId,
			status: ctx.runData.status,
			mode: ctx.runData.mode,
			error: ctx.runData.data.resultData.error,
			isRetry: ctx.runData.mode === 'retry',
			retryOf: ctx.retryOf,
		});
	}

	async onExecutionCrashed(event: RelayEventMap['execution-crashed']): Promise<void> {
		if (!this.shouldTrace({ type: 'executionCrashed', mode: event.mode })) return;
		this.tracer.endCrashedWorkflow({
			executionId: event.executionId,
			workflowId: event.workflowId,
			workflowName: event.workflowName,
			workflowVersionId: event.workflowVersionId,
			mode: event.mode,
			retryOf: event.retryOf,
			detector: event.detector,
			startedAt: event.startedAt,
			stoppedAt: event.stoppedAt,
			tracingContext: event.tracingContext,
			workflow: {
				customAttributes: this.buildWorkflowCustomAttributes(event.workflowCustomTelemetryTags),
			},
			project: event.project
				? {
						id: event.project.id,
						customAttributes: this.buildProjectCustomAttributes(event.project.customTelemetryTags),
					}
				: undefined,
			instance: this.buildInstanceContext(),
		});
	}

	@OnLifecycleEvent('nodeExecuteBefore')
	onNodeStart(ctx: NodeExecuteBeforeContext): void {
		if (!this.shouldTrace(ctx)) return;

		const node = ctx.workflow.nodes.find((n) => n.name === ctx.nodeName);
		if (!node) return;

		this.tracer.startNode({
			executionId: ctx.executionId,
			node,
			callerNodeName: getCallerNodeName(ctx),
			emitStartSpan: this.otelSettingsService.getSettings().emitNodeStartSpan,
		});
	}

	@OnLifecycleEvent('nodeExecuteAfter')
	onNodeEnd(ctx: NodeExecuteAfterContext): void {
		if (!this.shouldTrace(ctx)) return;

		const node = ctx.workflow.nodes.find((n) => n.name === ctx.nodeName);
		if (!node) return;

		this.tracer.endNode({
			executionId: ctx.executionId,
			node,
			inputItemCount: countInputItems(ctx),
			outputItemCount: countOutputItems(ctx.taskData.data),
			error: ctx.taskData.error ?? undefined,
			customAttributes: this.buildNodeCustomAttributes(ctx),
			genAiAttributes: buildNodeGenAiAttributes(
				node,
				ctx.taskData.metadata?.tracing,
				ctx.executionData.resultData.runData,
				ctx.workflow.connections,
			),
		});
	}

	private areCustomSpanAttributesLicensed(): boolean {
		return this.licenseState.isOtelCustomSpanAttributesLicensed();
	}

	private buildWorkflowCustomAttributes(
		customTelemetryTags: unknown,
	): CustomAttributes | undefined {
		const tags = getCustomTelemetryTags(customTelemetryTags);
		if (!tags?.length) return;
		if (!this.areCustomSpanAttributesLicensed()) return;

		const customAttributes: CustomAttributes = {};

		for (const { key, value } of tags) {
			const trimmedKey = key.trim();
			if (!trimmedKey) continue;

			customAttributes[trimmedKey] = value;
		}

		if (Object.keys(customAttributes).length === 0) return;

		return customAttributes;
	}

	// A later segment runs the workflow saved at the start, so its name can predate a rename.
	private async getCurrentWorkflowName(
		workflow: IWorkflowBase,
		executionId: string,
	): Promise<string> {
		try {
			const [current] = await this.workflowRepository.findByIds([workflow.id], {
				fields: ['name'],
			});
			return current?.name ?? workflow.name;
		} catch (error) {
			this.logger.warn('Failed to fetch workflow name for OTEL span', {
				workflowId: workflow.id,
				executionId,
				error: error instanceof Error ? error.message : String(error),
			});
			return workflow.name;
		}
	}

	private buildInstanceContext(): { customAttributes: CustomAttributes } | undefined {
		if (!this.areCustomSpanAttributesLicensed()) return undefined;

		const { instanceAttributes } = this.customAttributesConfig;
		if (Object.keys(instanceAttributes).length === 0) return undefined;

		return { customAttributes: instanceAttributes };
	}

	private buildProjectContext(project: Project | undefined): ProjectContext | undefined {
		if (!project) return undefined;

		return {
			id: project.id,
			// Personal project names hold the owner's name and email.
			name: project.type === 'team' ? project.name : undefined,
			customAttributes: this.buildProjectCustomAttributes(project.customTelemetryTags),
		};
	}

	private buildProjectCustomAttributes(
		tags: Array<{ key: string; value: string }> | undefined,
	): Record<string, string> | undefined {
		if (!this.areCustomSpanAttributesLicensed()) return undefined;
		if (!tags?.length) return undefined;

		const attrs: Record<string, string> = {};
		for (const { key, value } of tags) {
			attrs[key] = value;
		}
		return attrs;
	}

	private buildNodeCustomAttributes(ctx: NodeExecuteAfterContext): CustomAttributes | undefined {
		if (!ctx.taskData.metadata?.tracing) return undefined;
		if (!this.areCustomSpanAttributesLicensed()) return undefined;

		return Object.fromEntries(
			Object.entries(ctx.taskData.metadata.tracing)
				.filter(([key]) => !isGenAiAttributeKey(key))
				.map(([key, value]) => [key, String(value)]),
		);
	}
}

export function countOutputItems(data: NodeExecuteAfterContext['taskData']['data']): number {
	if (!data?.main) return 0;
	return data.main.reduce((sum, branch) => sum + (branch?.length ?? 0), 0);
}

export function countInputItems(ctx: NodeExecuteAfterContext): number {
	const runData = ctx.executionData.resultData.runData;
	let total = 0;

	for (const source of ctx.taskData.source) {
		if (!source) continue;
		const sourceRuns = runData[source.previousNode];
		if (!sourceRuns) continue;

		const run = sourceRuns[source.previousNodeRun ?? 0];
		if (!run?.data?.main) continue;

		const branch = run.data.main[source.previousNodeOutput ?? 0];
		total += branch?.length ?? 0;
	}

	return total;
}
