import type { LicenseState, Logger } from '@n8n/backend-common';
import { EventService } from '@n8n/backend-services';
import type { WorkflowEntity, WorkflowRepository } from '@n8n/db';
import {
	PubSubMetadata,
	type NodeExecuteAfterContext,
	type NodeExecuteBeforeContext,
	type WorkflowExecuteAfterContext,
	type WorkflowExecuteBeforeContext,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';
import { NodeConnectionTypes, Workflow } from 'n8n-workflow';
import type { INodeTypes, IRun, IRunExecutionData, WorkflowExecuteMode } from 'n8n-workflow';

import type { RelayEventMap } from '@/events/maps/relay.event-map';
import type { OwnershipService } from '@/services/ownership.service';

import type { ExecutionLevelTracer } from '../execution-level-tracer';
import { OtelLifecycleHandler, countInputItems, countOutputItems } from '../otel-lifecycle-handler';
import type { OtelSettingsService } from '../otel-settings.service';
import { OtelCustomAttributesConfig, type OtelConfig } from '../otel.config';
import type { OtelService } from '../otel.service';
import type { TracingContext, TraceContextService } from '../tracing-context';

const emptyExecutionData = {
	resultData: { runData: {}, pinData: {} },
	executionData: undefined,
} as unknown as IRunExecutionData;

const nodeTypes = mock<INodeTypes>();
const workflowRepository = mock<WorkflowRepository>();
const customAttributesConfig = new OtelCustomAttributesConfig();

function createWorkflowInstance() {
	return new Workflow({
		id: 'wf-1',
		name: 'Test',
		active: false,
		nodes: [],
		connections: {},
		nodeTypes,
	});
}

function makeOtelSettingsService(
	overrides: Partial<OtelConfig> = {},
): OtelSettingsService & { _settings: OtelConfig } {
	const _settings: OtelConfig = {
		enabled: true,
		productionExecutionsOnly: false,
		includeNodeSpans: true,
		emitWorkflowStartSpan: false,
		emitNodeStartSpan: false,
		exporterProtocol: 'http/protobuf',
		exporterEndpoint: 'http://localhost:4318',
		exporterTracingPath: '/v1/traces',
		exporterServiceName: 'n8n',
		exporterHeaders: '',
		tracesSampleRate: 1,
		startupConnectivityTimeoutMs: 2_000,
		injectOutbound: true,
		...overrides,
	};
	return {
		getSettings: () => ({ ..._settings, envManagedFields: [] }),
		_settings,
	} as unknown as OtelSettingsService & {
		_settings: OtelConfig;
	};
}

describe('OtelLifecycleHandler', () => {
	describe('onWorkflowStart', () => {
		const tracer = mock<ExecutionLevelTracer>();
		const traceContextService = mock<TraceContextService>();
		let otelSettingsService = makeOtelSettingsService();
		const ownershipService = mock<OwnershipService>();
		const logger = mock<Logger>();
		const licenseState = mock<LicenseState>();
		let handler: OtelLifecycleHandler;

		const parentTracingContext: TracingContext = {
			traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
		};

		const generatedSpanContext: TracingContext = {
			traceparent: '00-0af7651916cd43dd8448eb211c80319c-00f067aa0ba902b7-01',
		};

		const baseCtx: WorkflowExecuteBeforeContext = {
			type: 'workflowExecuteBefore',
			workflow: {
				id: 'wf-1',
				name: 'Test',
				versionId: 'v1',
				nodes: [],
				connections: {},
				active: false,
				isArchived: false,
				createdAt: new Date(),
				updatedAt: new Date(),
				activeVersionId: null,
			},
			mode: 'trigger',
			workflowInstance: createWorkflowInstance(),
			executionId: 'exec-sub',
		};

		beforeEach(() => {
			vi.clearAllMocks();
			customAttributesConfig.instanceAttributes = {};
			otelSettingsService = makeOtelSettingsService({ productionExecutionsOnly: false });
			handler = new OtelLifecycleHandler(
				tracer,
				traceContextService,
				mock<OtelService>(),
				otelSettingsService,
				ownershipService,
				workflowRepository,
				logger,
				licenseState,
				mock<EventService>(),
				customAttributesConfig,
			);
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(true);
			tracer.startWorkflow.mockReturnValue(generatedSpanContext);
			ownershipService.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-default' } as never);
		});

		it('should pass the instance customAttributes to the tracer when custom OTel span attributes are licensed', async () => {
			customAttributesConfig.instanceAttributes = { region: 'eu' };
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ instance: { customAttributes: { region: 'eu' } } }),
			);
		});

		it('should omit the instance customAttributes when custom OTel span attributes are not licensed', async () => {
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(false);
			customAttributesConfig.instanceAttributes = { region: 'eu' };
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow.mock.calls[0][0].instance).toBeUndefined();
		});

		it('should omit the instance customAttributes when no instance tags are configured', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow.mock.calls[0][0].instance).toBeUndefined();
		});

		it('should look up project via OwnershipService and pass id to the tracer', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce({ id: 'proj-1' } as never);

			await handler.onWorkflowStart(baseCtx);

			expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('wf-1');
			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ project: { id: 'proj-1' } }),
			);
		});

		it('should pass the project name to the tracer for a team project', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce({
				id: 'proj-1',
				name: 'Finance',
				type: 'team',
			} as never);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ project: expect.objectContaining({ name: 'Finance' }) }),
			);
		});

		it('should not pass the project name to the tracer for a personal project', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce({
				id: 'proj-1',
				name: 'Jane Doe <jane@example.com>',
				type: 'personal',
			} as never);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow.mock.calls[0][0].project?.name).toBeUndefined();
		});

		it('should pass project customAttributes to the tracer when project has telemetry tags', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce({
				id: 'proj-1',
				customTelemetryTags: [
					{ key: 'env', value: 'production' },
					{ key: 'team', value: 'platform' },
				],
			} as never);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					project: {
						id: 'proj-1',
						customAttributes: { env: 'production', team: 'platform' },
					},
				}),
			);
		});

		it('should omit project and workflow customAttributes when custom OTel span attributes are not licensed', async () => {
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(false);
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce({
				id: 'proj-1',
				customTelemetryTags: [{ key: 'env', value: 'production' }],
			} as never);

			await handler.onWorkflowStart({
				...baseCtx,
				workflow: {
					...baseCtx.workflow,
					settings: {
						customTelemetryTags: [{ key: 'workflowName', value: 'Workflow Name' }],
					},
				},
			});

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					project: { id: 'proj-1', customAttributes: undefined },
					workflow: expect.objectContaining({ customAttributes: undefined }),
				}),
			);
		});

		it('should pass undefined customAttributes when project has no telemetry tags', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce({
				id: 'proj-empty',
				customTelemetryTags: [],
			} as never);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					project: { id: 'proj-empty', customAttributes: undefined },
				}),
			);
		});

		it('should start workflow span without project if project lookup fails', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockRejectedValueOnce(new Error('DB error'));

			await expect(handler.onWorkflowStart(baseCtx)).resolves.not.toThrow();

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ project: undefined }),
			);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to fetch project for OTEL span',
				expect.objectContaining({ workflowId: 'wf-1', executionId: 'exec-sub' }),
			);
		});

		it('should use own tracingContext when present (webhook case)', async () => {
			const ownContext: TracingContext = {
				traceparent: '00-aaaa651916cd43dd8448eb211c80319c-aaaa67aa0ba902b7-01',
			};
			traceContextService.get.mockResolvedValueOnce(ownContext);

			await handler.onWorkflowStart(baseCtx);

			expect(traceContextService.get).toHaveBeenCalledTimes(1);
			expect(traceContextService.get).toHaveBeenCalledWith('exec-sub');
			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ tracingContext: ownContext }),
			);
		});

		it('should pass the saved identity of the execution itself to the tracer', async () => {
			const identity = {
				'n8n.execution.id': 'exec-sub',
				'n8n.workflow.id': 'wf-1',
				'n8n.workflow.name': 'Before',
			};
			traceContextService.get.mockResolvedValueOnce({
				traceparent: '00-bbbb651916cd43dd8448eb211c80319c-bbbb67aa0ba902b7-01',
				identity,
			});

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ savedIdentity: identity }),
			);
		});

		it('should pass the current workflow name when the execution has a saved identity', async () => {
			traceContextService.get.mockResolvedValueOnce({
				traceparent: '00-bbbb651916cd43dd8448eb211c80319c-bbbb67aa0ba902b7-01',
				identity: { 'n8n.execution.id': 'exec-1', 'n8n.workflow.id': 'wf-1' },
			});
			workflowRepository.findByIds.mockResolvedValueOnce([
				{ id: 'wf-1', name: 'Renamed' } as WorkflowEntity,
			]);

			await handler.onWorkflowStart(baseCtx);

			expect(workflowRepository.findByIds).toHaveBeenCalledWith(['wf-1'], { fields: ['name'] });
			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ workflow: expect.objectContaining({ name: 'Renamed' }) }),
			);
		});

		it('should not look up the workflow name for the first segment of an execution', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart(baseCtx);

			expect(workflowRepository.findByIds).not.toHaveBeenCalled();
		});

		it('should inherit parent tracingContext for sub-workflows', async () => {
			traceContextService.get.mockResolvedValueOnce(parentTracingContext);

			const ctx: WorkflowExecuteBeforeContext = {
				...baseCtx,
				executionData: {
					parentExecution: { executionId: 'exec-parent', workflowId: 'wf-parent' },
				} as IRunExecutionData,
			};

			await handler.onWorkflowStart(ctx);

			expect(traceContextService.get).toHaveBeenCalledTimes(1);
			expect(traceContextService.get).toHaveBeenCalledWith('exec-parent');
			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ tracingContext: parentTracingContext }),
			);
		});

		it('should not pass the saved identity of the parent to the tracer for sub-workflows', async () => {
			traceContextService.get.mockResolvedValueOnce({
				...parentTracingContext,
				identity: { 'n8n.execution.id': 'exec-parent', 'n8n.workflow.id': 'wf-parent' },
			});

			await handler.onWorkflowStart({
				...baseCtx,
				executionData: {
					parentExecution: { executionId: 'exec-parent', workflowId: 'wf-parent' },
				} as IRunExecutionData,
			});

			expect(tracer.startWorkflow.mock.calls[0][0].savedIdentity).toBeUndefined();
		});

		it('should inherit parent tracingContext for error workflows, linking the span to the failed execution', async () => {
			traceContextService.get.mockResolvedValueOnce(parentTracingContext);

			const ctx: WorkflowExecuteBeforeContext = {
				...baseCtx,
				executionId: 'exec-error-workflow',
				executionData: {
					parentExecution: { executionId: 'exec-failed', workflowId: 'wf-failed' },
				} as IRunExecutionData,
			};

			await handler.onWorkflowStart(ctx);

			// Should look up the failed parent execution's trace context, not the error workflow one
			expect(traceContextService.get).toHaveBeenCalledTimes(1);
			expect(traceContextService.get).toHaveBeenCalledWith('exec-failed');
			expect(traceContextService.get).not.toHaveBeenCalledWith('exec-error-workflow');
			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ tracingContext: parentTracingContext }),
			);
		});

		it('should create root span when no own or parent context exists', async () => {
			traceContextService.get.mockResolvedValue(undefined);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ tracingContext: undefined }),
			);
		});

		it('should not look up parent when executionData has no parentExecution', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart(baseCtx);

			expect(traceContextService.get).toHaveBeenCalledTimes(1);
			expect(traceContextService.get).toHaveBeenCalledWith('exec-sub');
		});

		it('should not ask for a workflow start span when the flag is off', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ emitStartSpan: false }),
			);
		});

		it('should ask for a workflow start span when the flag is on', async () => {
			otelSettingsService._settings.emitWorkflowStartSpan = true;
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ emitStartSpan: true }),
			);
		});

		it('should ask for a workflow start span without a workflow instance (queue-mode main)', async () => {
			otelSettingsService._settings.emitWorkflowStartSpan = true;
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart({ ...baseCtx, workflowInstance: undefined });

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ emitStartSpan: true }),
			);
		});

		it('should always persist generated spanContext', async () => {
			traceContextService.get.mockResolvedValueOnce(parentTracingContext);

			await handler.onWorkflowStart(baseCtx);

			expect(traceContextService.persist).toHaveBeenCalledWith('exec-sub', generatedSpanContext);
		});

		it('should pass literal workflow custom telemetry tags to the tracer', async () => {
			await handler.onWorkflowStart({
				...baseCtx,
				workflow: {
					...baseCtx.workflow,
					settings: {
						customTelemetryTags: [
							{ key: ' environment ', value: 'production' },
							{ key: 'workflowName', value: 'Workflow Name' },
							{ key: 'mode', value: 'manual' },
						],
					},
				},
			});

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow: expect.objectContaining({
						customAttributes: {
							environment: 'production',
							workflowName: 'Workflow Name',
							mode: 'manual',
						},
					}),
				}),
			);
		});

		it('should skip workflow custom telemetry tags with empty keys', async () => {
			await handler.onWorkflowStart({
				...baseCtx,
				workflow: {
					...baseCtx.workflow,
					settings: {
						customTelemetryTags: [
							{ key: ' ', value: 'empty-key' },
							{ key: 'status', value: 'undefined' },
							{ key: 'objectValue', value: 'nested true' },
							{ key: 'fallback', value: 'missing value' },
						],
					},
				},
			});

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow: expect.objectContaining({
						customAttributes: {
							status: 'undefined',
							objectValue: 'nested true',
							fallback: 'missing value',
						},
					}),
				}),
			);
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('should omit customAttributes when workflow custom telemetry tags are absent', async () => {
			await handler.onWorkflowStart(baseCtx);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow: expect.objectContaining({ customAttributes: undefined }),
				}),
			);
		});

		it('should extract tags from a { tag: [...] } object shape', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart({
				...baseCtx,
				workflow: {
					...baseCtx.workflow,
					settings: {
						customTelemetryTags: { tag: [{ key: 'env', value: 'prod' }] } as unknown as [],
					},
				},
			});

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow: expect.objectContaining({ customAttributes: { env: 'prod' } }),
				}),
			);
		});

		it('should return undefined when { tag } is not an array', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowStart({
				...baseCtx,
				workflow: {
					...baseCtx.workflow,
					settings: {
						customTelemetryTags: { tag: 'not-an-array' } as unknown as [],
					},
				},
			});

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow: expect.objectContaining({ customAttributes: undefined }),
				}),
			);
		});
	});

	describe('onWorkflowResume', () => {
		const tracer = mock<ExecutionLevelTracer>();
		const traceContextService = mock<TraceContextService>();
		let otelSettingsService = makeOtelSettingsService();
		const ownershipService = mock<OwnershipService>();
		const logger = mock<Logger>();
		const licenseState = mock<LicenseState>();
		let handler: OtelLifecycleHandler;

		const prePauseContext: TracingContext = {
			traceparent: '00-0af7651916cd43dd8448eb211c80319c-1111111111111111-01',
		};
		const resumedSpanContext: TracingContext = {
			traceparent: '00-0af7651916cd43dd8448eb211c80319c-2222222222222222-01',
		};

		beforeEach(() => {
			vi.clearAllMocks();
			customAttributesConfig.instanceAttributes = {};
			otelSettingsService = makeOtelSettingsService({ productionExecutionsOnly: false });
			handler = new OtelLifecycleHandler(
				tracer,
				traceContextService,
				mock<OtelService>(),
				otelSettingsService,
				ownershipService,
				workflowRepository,
				logger,
				licenseState,
				mock<EventService>(),
				customAttributesConfig,
			);
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(true);
			tracer.startWorkflow.mockReturnValue(resumedSpanContext);
			ownershipService.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-default' } as never);
		});

		it('should pass the instance customAttributes to the tracer on resume', async () => {
			customAttributesConfig.instanceAttributes = { region: 'eu' };
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: { id: 'wf-1', name: 'Test', versionId: 'v1', nodes: [], connections: {} },
				workflowInstance: undefined as never,
				executionData: undefined as never,
				executionId: 'exec-resume-instance',
			} as never);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ instance: { customAttributes: { region: 'eu' } } }),
			);
		});

		it('should look up project via OwnershipService on resume', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce({
				id: 'resume-proj',
			} as never);

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: { id: 'wf-1', name: 'Test', versionId: 'v1', nodes: [], connections: {} },
				workflowInstance: undefined as never,
				executionData: undefined as never,
				executionId: 'exec-resume',
			} as never);

			expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('wf-1');
			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ project: { id: 'resume-proj' } }),
			);
		});

		it('should pass project customAttributes on resume when project has telemetry tags', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce({
				id: 'resume-proj-tags',
				customTelemetryTags: [{ key: 'env', value: 'staging' }],
			} as never);

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: { id: 'wf-1', name: 'Test', versionId: 'v1', nodes: [], connections: {} },
				workflowInstance: undefined as never,
				executionData: undefined as never,
				executionId: 'exec-resume-tags',
			} as never);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					project: {
						id: 'resume-proj-tags',
						customAttributes: { env: 'staging' },
					},
				}),
			);
		});

		it('should omit project customAttributes on resume when custom OTel span attributes are not licensed', async () => {
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(false);
			traceContextService.get.mockResolvedValueOnce(undefined);
			ownershipService.getWorkflowProjectCached.mockResolvedValueOnce({
				id: 'resume-proj-tags',
				customTelemetryTags: [{ key: 'env', value: 'staging' }],
			} as never);

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: {
					id: 'wf-1',
					name: 'Test',
					versionId: 'v1',
					nodes: [],
					connections: {},
					settings: { customTelemetryTags: [{ key: 'workflowName', value: 'Workflow Name' }] },
				},
				workflowInstance: undefined as never,
				executionData: undefined as never,
				executionId: 'exec-resume-tags',
			} as never);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					project: {
						id: 'resume-proj-tags',
						customAttributes: undefined,
					},
					workflow: expect.objectContaining({ customAttributes: undefined }),
				}),
			);
		});

		it('should start workflow span without project if project lookup fails on resume', async () => {
			ownershipService.getWorkflowProjectCached.mockRejectedValueOnce(new Error('DB error'));

			await expect(
				handler.onWorkflowResume({
					type: 'workflowExecuteResume',
					workflow: { id: 'wf-1', name: 'Test', versionId: 'v1', nodes: [], connections: {} },
					workflowInstance: undefined as never,
					executionData: undefined as never,
					executionId: 'exec-resume',
				} as never),
			).resolves.not.toThrow();

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ project: undefined }),
			);
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to fetch project for OTEL span',
				expect.objectContaining({ workflowId: 'wf-1', executionId: 'exec-resume' }),
			);
		});

		it('should parent the resumed span on the pre-wait span and persist the new context', async () => {
			traceContextService.get.mockResolvedValueOnce(prePauseContext);

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: { id: 'wf-1', name: 'Test', versionId: 'v1', nodes: [], connections: {} },
				workflowInstance: createWorkflowInstance(),
				executionData: undefined as never,
				executionId: 'exec-resume',
			} as never);

			expect(traceContextService.get).toHaveBeenCalledWith('exec-resume');
			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					executionId: 'exec-resume',
					tracingContext: prePauseContext,
					linkTo: prePauseContext,
				}),
			);
			expect(traceContextService.persist).toHaveBeenCalledWith('exec-resume', resumedSpanContext);
		});

		it('should pass the saved identity to the tracer on resume', async () => {
			const identity = {
				'n8n.execution.id': 'exec-resume',
				'n8n.workflow.id': 'wf-1',
				'n8n.workflow.name': 'Before',
			};
			traceContextService.get.mockResolvedValueOnce({ ...prePauseContext, identity });

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: { id: 'wf-1', name: 'After', versionId: 'v1', nodes: [], connections: {} },
				workflowInstance: createWorkflowInstance(),
				executionData: undefined as never,
				executionId: 'exec-resume',
			} as never);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ savedIdentity: identity }),
			);
		});

		it('should pass the current workflow name on resume', async () => {
			traceContextService.get.mockResolvedValueOnce(prePauseContext);
			workflowRepository.findByIds.mockResolvedValueOnce([
				{ id: 'wf-1', name: 'Renamed' } as WorkflowEntity,
			]);

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: { id: 'wf-1', name: 'Before', versionId: 'v1', nodes: [], connections: {} },
				workflowInstance: createWorkflowInstance(),
				executionData: undefined as never,
				executionId: 'exec-resume',
			} as never);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ workflow: expect.objectContaining({ name: 'Renamed' }) }),
			);
		});

		it('should keep the saved workflow name on resume if the name lookup fails', async () => {
			traceContextService.get.mockResolvedValueOnce(prePauseContext);
			workflowRepository.findByIds.mockRejectedValueOnce(new Error('db down'));

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: { id: 'wf-1', name: 'Before', versionId: 'v1', nodes: [], connections: {} },
				workflowInstance: createWorkflowInstance(),
				executionData: undefined as never,
				executionId: 'exec-resume',
			} as never);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ workflow: expect.objectContaining({ name: 'Before' }) }),
			);
		});

		it('should ask for a workflow start span on resume when the flag is on', async () => {
			otelSettingsService._settings.emitWorkflowStartSpan = true;
			traceContextService.get.mockResolvedValueOnce(prePauseContext);

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: { id: 'wf-1', name: 'Test', versionId: 'v1', nodes: [], connections: {} },
				workflowInstance: createWorkflowInstance(),
				executionData: undefined as never,
				executionId: 'exec-resume',
			} as never);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ emitStartSpan: true }),
			);
		});

		it('should start a root span when no pre-wait context is persisted', async () => {
			traceContextService.get.mockResolvedValueOnce(undefined);

			await handler.onWorkflowResume({
				type: 'workflowExecuteResume',
				workflow: { id: 'wf-1', name: 'Test', versionId: 'v1', nodes: [], connections: {} },
				workflowInstance: createWorkflowInstance(),
				executionData: undefined as never,
				executionId: 'exec-resume',
			} as never);

			expect(tracer.startWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ tracingContext: undefined, linkTo: undefined }),
			);
			expect(traceContextService.persist).toHaveBeenCalledWith('exec-resume', resumedSpanContext);
		});
	});

	describe('onWorkflowEnd', () => {
		const tracer = mock<ExecutionLevelTracer>();
		const traceContextService = mock<TraceContextService>();
		let otelSettingsService = makeOtelSettingsService();
		const ownershipService = mock<OwnershipService>();
		const logger = mock<Logger>();
		const licenseState = mock<LicenseState>();
		let handler: OtelLifecycleHandler;

		beforeEach(() => {
			vi.clearAllMocks();
			otelSettingsService = makeOtelSettingsService({ productionExecutionsOnly: false });
			handler = new OtelLifecycleHandler(
				tracer,
				traceContextService,
				mock<OtelService>(),
				otelSettingsService,
				ownershipService,
				workflowRepository,
				logger,
				licenseState,
				mock<EventService>(),
				customAttributesConfig,
			);
		});

		const makeCtx = (
			overrides: Partial<IRun> = {},
			retryOf?: string,
		): WorkflowExecuteAfterContext =>
			({
				type: 'workflowExecuteAfter',
				workflow: { id: 'wf-1', name: 'Test', nodes: [], connections: {} },
				executionId: 'exec-1',
				newStaticData: {},
				retryOf,
				runData: {
					status: 'success',
					mode: 'manual',
					data: { resultData: { runData: {}, pinData: {} } },
					...overrides,
				},
			}) as unknown as WorkflowExecuteAfterContext;

		it('should delegate to tracer.endWorkflow with mapped runData fields', () => {
			handler.onWorkflowEnd(makeCtx({ status: 'success', mode: 'webhook' }));

			expect(tracer.endWorkflow).toHaveBeenCalledWith({
				executionId: 'exec-1',
				status: 'success',
				mode: 'webhook',
				error: undefined,
				isRetry: false,
				retryOf: undefined,
			});
		});

		it('should forward error from runData.data.resultData', () => {
			const error = new Error('boom');
			const ctx = makeCtx({
				status: 'error',
				mode: 'manual',
				data: { resultData: { runData: {}, pinData: {}, error } },
			} as unknown as Partial<IRun>);

			handler.onWorkflowEnd(ctx);

			expect(tracer.endWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ status: 'error', error }),
			);
		});

		it('should derive isRetry from mode=retry and pass retryOf', () => {
			handler.onWorkflowEnd(makeCtx({ status: 'success', mode: 'retry' }, 'exec-original'));

			expect(tracer.endWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ isRetry: true, retryOf: 'exec-original' }),
			);
		});
	});

	describe('onExecutionCrashed', () => {
		const tracer = mock<ExecutionLevelTracer>();
		const traceContextService = mock<TraceContextService>();
		const ownershipService = mock<OwnershipService>();
		const logger = mock<Logger>();
		const licenseState = mock<LicenseState>();

		const eventTracingContext: TracingContext = {
			traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
		};

		const startedAt = new Date('2025-01-01T00:00:00.000Z');
		const stoppedAt = new Date('2025-01-01T00:01:00.000Z');

		const makeEvent = (
			overrides: Partial<RelayEventMap['execution-crashed']> = {},
		): RelayEventMap['execution-crashed'] => ({
			executionId: 'exec-1',
			workflowId: 'wf-1',
			workflowName: 'Test',
			mode: 'trigger',
			startedAt,
			stoppedAt,
			detector: 'queue-recovery',
			hostId: 'main-1',
			...overrides,
		});

		const makeHandler = (overrides: Partial<OtelConfig> = {}, eventService?: EventService) =>
			new OtelLifecycleHandler(
				tracer,
				traceContextService,
				mock<OtelService>(),
				makeOtelSettingsService(overrides),
				ownershipService,
				workflowRepository,
				logger,
				licenseState,
				eventService ?? mock<EventService>(),
				customAttributesConfig,
			);

		beforeEach(() => {
			vi.clearAllMocks();
			customAttributesConfig.instanceAttributes = {};
		});

		it('should pass the instance customAttributes when ending a crashed workflow', async () => {
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(true);
			customAttributesConfig.instanceAttributes = { region: 'eu' };

			await makeHandler().onExecutionCrashed(makeEvent());

			expect(tracer.endCrashedWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ instance: { customAttributes: { region: 'eu' } } }),
			);
		});

		it('should handle the `execution-crashed` event once initialised', async () => {
			const eventService = new EventService();
			makeHandler({}, eventService).init();

			eventService.emit('execution-crashed', makeEvent());
			await new Promise(setImmediate);

			expect(tracer.endCrashedWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ executionId: 'exec-1', detector: 'queue-recovery' }),
			);
		});

		it('should end the crashed workflow span when the event carries no trace context', async () => {
			await makeHandler().onExecutionCrashed(makeEvent());

			expect(traceContextService.get).not.toHaveBeenCalled();
			expect(tracer.endCrashedWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({ executionId: 'exec-1', tracingContext: undefined }),
			);
		});

		it('should do nothing when tracing is disabled', async () => {
			await makeHandler({ enabled: false }).onExecutionCrashed(makeEvent());

			expect(traceContextService.get).not.toHaveBeenCalled();
			expect(tracer.endCrashedWorkflow).not.toHaveBeenCalled();
		});

		it('should do nothing for a manual execution when productionExecutionsOnly is true', async () => {
			await makeHandler({ productionExecutionsOnly: true }).onExecutionCrashed(
				makeEvent({ mode: 'manual' }),
			);

			expect(traceContextService.get).not.toHaveBeenCalled();
			expect(tracer.endCrashedWorkflow).not.toHaveBeenCalled();
		});

		it('should end the crashed workflow span with the trace context on the event', async () => {
			await makeHandler().onExecutionCrashed(makeEvent({ tracingContext: eventTracingContext }));

			expect(traceContextService.get).not.toHaveBeenCalled();
			expect(tracer.endCrashedWorkflow).toHaveBeenCalledWith({
				executionId: 'exec-1',
				workflowId: 'wf-1',
				workflowName: 'Test',
				workflowVersionId: undefined,
				mode: 'trigger',
				retryOf: undefined,
				detector: 'queue-recovery',
				startedAt,
				stoppedAt,
				tracingContext: eventTracingContext,
				workflow: { customAttributes: undefined },
				project: undefined,
			});
		});

		it('should pass the version id, retry source, project and custom attributes on the event', async () => {
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(true);

			await makeHandler().onExecutionCrashed(
				makeEvent({
					workflowVersionId: 'version-1',
					retryOf: 'exec-original',
					workflowCustomTelemetryTags: [{ key: 'workflowTag', value: 'checkout' }],
					project: { id: 'project-1', customTelemetryTags: [{ key: 'team', value: 'platform' }] },
				}),
			);

			expect(tracer.endCrashedWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					workflowVersionId: 'version-1',
					retryOf: 'exec-original',
					workflow: { customAttributes: { workflowTag: 'checkout' } },
					project: { id: 'project-1', customAttributes: { team: 'platform' } },
				}),
			);
		});

		it('should omit the custom attributes but keep the project id when they are not licensed', async () => {
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(false);

			await makeHandler().onExecutionCrashed(
				makeEvent({
					workflowCustomTelemetryTags: [{ key: 'workflowTag', value: 'checkout' }],
					project: { id: 'project-1', customTelemetryTags: [{ key: 'team', value: 'platform' }] },
				}),
			);

			expect(tracer.endCrashedWorkflow).toHaveBeenCalledWith(
				expect.objectContaining({
					workflow: { customAttributes: undefined },
					project: { id: 'project-1', customAttributes: undefined },
				}),
			);
		});
	});

	describe('onNodeStart / onNodeEnd', () => {
		const tracer = mock<ExecutionLevelTracer>();
		const traceContextService = mock<TraceContextService>();
		let otelSettingsService = makeOtelSettingsService();
		const ownershipService = mock<OwnershipService>();
		const logger = mock<Logger>();
		const licenseState = mock<LicenseState>();
		let handler: OtelLifecycleHandler;

		const node = { id: 'n1', name: 'Node1', type: 'test', typeVersion: 1 };

		const makeStartCtx = (
			nodeName = 'Node1',
			source: NodeExecuteBeforeContext['taskData']['source'] = [],
			connections: NodeExecuteBeforeContext['workflow']['connections'] = {},
		): NodeExecuteBeforeContext =>
			({
				type: 'nodeExecuteBefore',
				workflow: { id: 'wf-1', name: 'Test', nodes: [node], connections },
				nodeName,
				executionId: 'exec-1',
				taskData: { startTime: 0, executionIndex: 0, source },
			}) as unknown as NodeExecuteBeforeContext;

		const makeEndCtx = (
			overrides: Partial<NodeExecuteAfterContext['taskData']> = {},
			nodeName = 'Node1',
		): NodeExecuteAfterContext =>
			({
				type: 'nodeExecuteAfter',
				workflow: { id: 'wf-1', name: 'Test', nodes: [node], connections: {} },
				nodeName,
				executionId: 'exec-1',
				taskData: {
					startTime: 0,
					executionTime: 10,
					executionIndex: 0,
					source: [],
					data: { main: [[{ json: {} }]] },
					...overrides,
				},
				executionData: emptyExecutionData,
			}) as unknown as NodeExecuteAfterContext;

		beforeEach(() => {
			vi.clearAllMocks();
			otelSettingsService = makeOtelSettingsService({
				productionExecutionsOnly: false,
				includeNodeSpans: true,
			});
			handler = new OtelLifecycleHandler(
				tracer,
				traceContextService,
				mock<OtelService>(),
				otelSettingsService,
				ownershipService,
				workflowRepository,
				logger,
				licenseState,
				mock<EventService>(),
				customAttributesConfig,
			);
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(true);
		});

		it('should skip node spans when includeNodeSpans is false', () => {
			otelSettingsService._settings.includeNodeSpans = false;
			handler = new OtelLifecycleHandler(
				tracer,
				traceContextService,
				mock<OtelService>(),
				otelSettingsService,
				ownershipService,
				workflowRepository,
				logger,
				licenseState,
				mock<EventService>(),
				customAttributesConfig,
			);

			handler.onNodeStart(makeStartCtx());
			handler.onNodeEnd(makeEndCtx());

			expect(tracer.startNode).not.toHaveBeenCalled();
			expect(tracer.endNode).not.toHaveBeenCalled();
		});

		it('should call tracer.startNode with the resolved node', () => {
			handler.onNodeStart(makeStartCtx());

			expect(tracer.startNode).toHaveBeenCalledWith({
				executionId: 'exec-1',
				node,
				emitStartSpan: false,
			});
		});

		it('should ask for a node start span when the flag is on', () => {
			otelSettingsService._settings.emitNodeStartSpan = true;

			handler.onNodeStart(makeStartCtx());

			expect(tracer.startNode).toHaveBeenCalledWith(
				expect.objectContaining({ emitStartSpan: true }),
			);
		});

		it('should not call tracer.startNode when node is not found in workflow', () => {
			handler.onNodeStart(makeStartCtx('MissingNode'));

			expect(tracer.startNode).not.toHaveBeenCalled();
		});

		it.each([
			NodeConnectionTypes.AiTool,
			NodeConnectionTypes.AiLanguageModel,
			NodeConnectionTypes.AiMemory,
			NodeConnectionTypes.AiOutputParser,
			NodeConnectionTypes.AiEmbedding,
		])('should pass the previous node as the caller when it is connected by %s', (type) => {
			handler.onNodeStart(
				makeStartCtx('Node1', [{ previousNode: 'AI Agent', previousNodeRun: 0 }], {
					Node1: { [type]: [[{ node: 'AI Agent', type, index: 0 }]] },
				}),
			);

			expect(tracer.startNode).toHaveBeenCalledWith(
				expect.objectContaining({ callerNodeName: 'AI Agent' }),
			);
		});

		it.each([
			['empty', []],
			['null', [null]],
		])('should pass no caller when the task source is %s', (_, source) => {
			handler.onNodeStart(makeStartCtx('Node1', source));

			expect(tracer.startNode).toHaveBeenCalledWith(
				expect.objectContaining({ callerNodeName: undefined }),
			);
		});

		it('should pass no caller when the previous node is connected by main only', () => {
			handler.onNodeStart(
				makeStartCtx('Node1', [{ previousNode: 'Trigger', previousNodeRun: 0 }], {
					Trigger: { main: [[{ node: 'Node1', type: 'main', index: 0 }]] },
				}),
			);

			expect(tracer.startNode).toHaveBeenCalledWith(
				expect.objectContaining({ callerNodeName: undefined }),
			);
		});

		const chatModelTracing = {
			'gen_ai.operation.name': 'chat',
			'gen_ai.provider.name': 'openai',
			'gen_ai.usage.input_tokens': 5,
			'gen_ai.usage.output_tokens': 10,
		};

		it('should call tracer.endNode with counted items, coerced customAttributes and raw GenAI attributes', () => {
			const ctx = makeEndCtx({
				source: [{ previousNode: 'Trigger', previousNodeRun: 0 }],
				data: { main: [[{ json: {} }, { json: {} }]] },
				metadata: {
					tracing: { 'llm.model': 'gpt-4o', 'llm.tokens': 500, ...chatModelTracing },
				},
			} as unknown as Partial<NodeExecuteAfterContext['taskData']>);
			(ctx.executionData as unknown as IRunExecutionData).resultData.runData = {
				Trigger: [
					{
						startTime: 0,
						executionTime: 1,
						executionIndex: 0,
						source: [],
						data: { main: [[{ json: {} }]] },
					},
				],
			};

			handler.onNodeEnd(ctx);

			expect(tracer.endNode).toHaveBeenCalledWith({
				executionId: 'exec-1',
				node,
				inputItemCount: 1,
				outputItemCount: 2,
				error: undefined,
				customAttributes: { 'llm.model': 'gpt-4o', 'llm.tokens': '500' },
				genAiAttributes: chatModelTracing,
			});
		});

		it('should pass undefined customAttributes when metadata.tracing is absent', () => {
			handler.onNodeEnd(makeEndCtx());

			expect(tracer.endNode).toHaveBeenCalledWith(
				expect.objectContaining({ customAttributes: undefined }),
			);
		});

		it('should omit node customAttributes but keep GenAI attributes when custom OTel span attributes are not licensed', () => {
			licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(false);

			handler.onNodeEnd(
				makeEndCtx({
					metadata: {
						tracing: { 'llm.model': 'gpt-4o', 'llm.tokens': 500, ...chatModelTracing },
					},
				} as unknown as Partial<NodeExecuteAfterContext['taskData']>),
			);

			expect(tracer.endNode).toHaveBeenCalledWith(
				expect.objectContaining({
					customAttributes: undefined,
					genAiAttributes: chatModelTracing,
				}),
			);
		});

		describe('AI Agent span', () => {
			const agentNode = {
				id: 'agent-id',
				name: 'AI Agent',
				type: '@n8n/n8n-nodes-langchain.agent',
				typeVersion: 3,
			};

			const task = (
				executionIndex: number,
				source: ({ previousNode: string; previousNodeRun: number } | null)[],
				tracing?: Record<string, string | number | boolean>,
			) => ({
				startTime: 0,
				executionTime: 1,
				executionIndex,
				source,
				data: {},
				metadata: tracing ? { tracing } : undefined,
			});

			const chatCall = (
				executionIndex: number,
				tracing: Record<string, string | number | boolean>,
				previousNode = 'AI Agent',
				previousNodeRun = 0,
			) =>
				task(executionIndex, [{ previousNode, previousNodeRun }], {
					'gen_ai.operation.name': 'chat',
					...tracing,
				});

			const languageModelOf = (agentName: string) => ({
				ai_languageModel: [[{ node: agentName, type: 'ai_languageModel', index: 0 }]],
			});

			const endAgent = (runData: Record<string, unknown[]>) => {
				const agentTask = task(10, []);
				handler.onNodeEnd({
					type: 'nodeExecuteAfter',
					workflow: {
						id: 'wf-1',
						name: 'Test',
						nodes: [agentNode],
						connections: {
							'OpenAI Chat Model': languageModelOf('AI Agent'),
							'Other Chat Model': languageModelOf('Other Agent'),
						},
					},
					nodeName: 'AI Agent',
					executionId: 'exec-1',
					taskData: agentTask,
					executionData: {
						resultData: { runData: { 'AI Agent': [agentTask], ...runData }, pinData: {} },
					},
				} as unknown as NodeExecuteAfterContext);
				return tracer.endNode.mock.calls[0][0].genAiAttributes;
			};

			it('should sum the usage of the chat calls of this Agent run', () => {
				const genAiAttributes = endAgent({
					'OpenAI Chat Model': [
						chatCall(2, {
							'gen_ai.provider.name': 'openai',
							'gen_ai.request.model': 'gpt-4o-mini',
							'gen_ai.usage.input_tokens': 7,
							'gen_ai.usage.output_tokens': 3,
						}),
						chatCall(1, {
							'gen_ai.provider.name': 'openai',
							'gen_ai.request.model': 'gpt-4o',
							'gen_ai.usage.input_tokens': 5,
							'gen_ai.usage.output_tokens': 10,
						}),
						chatCall(
							3,
							{ 'gen_ai.usage.input_tokens': 100, 'gen_ai.usage.output_tokens': 100 },
							'AI Agent',
							1,
						),
					],
					'Other Chat Model': [
						chatCall(
							4,
							{ 'gen_ai.usage.input_tokens': 100, 'gen_ai.usage.output_tokens': 100 },
							'Other Agent',
						),
					],
				});

				expect(genAiAttributes).toEqual({
					'gen_ai.operation.name': 'invoke_agent',
					'gen_ai.agent.name': 'AI Agent',
					'gen_ai.agent.id': 'agent-id',
					'gen_ai.provider.name': 'openai',
					'gen_ai.request.model': 'gpt-4o',
					'gen_ai.usage.input_tokens': 12,
					'gen_ai.usage.output_tokens': 13,
				});
			});

			it('should mark usage as not reported when a chat call has no usage', () => {
				const genAiAttributes = endAgent({
					'OpenAI Chat Model': [
						chatCall(1, { 'gen_ai.usage.input_tokens': 5, 'gen_ai.usage.output_tokens': 10 }),
						chatCall(2, { 'n8n.llm.usage_reported': false }),
					],
				});

				expect(genAiAttributes).toMatchObject({
					'gen_ai.usage.input_tokens': 5,
					'gen_ai.usage.output_tokens': 10,
					'n8n.llm.usage_reported': false,
				});
			});

			it('should set only the agent attributes when the Agent made no chat calls', () => {
				const genAiAttributes = endAgent({
					Trigger: [task(0, [])],
					Tool: [task(1, [null])],
				});

				expect(genAiAttributes).toEqual({
					'gen_ai.operation.name': 'invoke_agent',
					'gen_ai.agent.name': 'AI Agent',
					'gen_ai.agent.id': 'agent-id',
				});
			});
		});

		it('should mark the span of a node connected as a tool with the tool operation and the node name', () => {
			const ctx = makeEndCtx();
			ctx.workflow.connections = {
				Node1: { ai_tool: [[{ node: 'AI Agent', type: 'ai_tool', index: 0 }]] },
			};

			handler.onNodeEnd(ctx);

			expect(tracer.endNode).toHaveBeenCalledWith(
				expect.objectContaining({
					genAiAttributes: {
						'gen_ai.operation.name': 'execute_tool',
						'gen_ai.tool.name': 'Node1',
					},
				}),
			);
		});

		it('should forward taskData.error to tracer.endNode', () => {
			const error = new Error('node failure');
			handler.onNodeEnd(
				makeEndCtx({ error } as unknown as Partial<NodeExecuteAfterContext['taskData']>),
			);

			expect(tracer.endNode).toHaveBeenCalledWith(expect.objectContaining({ error }));
		});

		it('should not call tracer.endNode when node is not found in workflow', () => {
			handler.onNodeEnd(makeEndCtx({}, 'MissingNode'));

			expect(tracer.endNode).not.toHaveBeenCalled();
		});
	});
});

describe('productionExecutionsOnly filter', () => {
	const tracer = mock<ExecutionLevelTracer>();
	const traceContextService = mock<TraceContextService>();
	let otelSettingsService = makeOtelSettingsService();
	const ownershipService = mock<OwnershipService>();
	const logger = mock<Logger>();
	const licenseState = mock<LicenseState>();
	let handler: OtelLifecycleHandler;

	const node1 = {
		id: 'node-1',
		name: 'Node1',
		type: 'n8n-nodes-base.set',
		typeVersion: 1,
		position: [0, 0] as [number, number],
		parameters: {},
	};

	const publishedWorkflow = {
		id: 'wf-1',
		name: 'Test',
		versionId: 'v1',
		nodes: [node1],
		connections: {},
		active: true,
		isArchived: false,
		createdAt: new Date(),
		updatedAt: new Date(),
		activeVersionId: 'av-1',
	};

	const snapshot = {
		id: 'wf-1',
		name: 'Test',
		nodes: [node1],
		connections: {},
		settings: {},
		nodeGroups: [],
	};

	const makeWorkflowStartCtx = (
		workflow: object,
		mode: WorkflowExecuteMode,
	): WorkflowExecuteBeforeContext => ({
		type: 'workflowExecuteBefore',
		workflow: workflow as never,
		mode,
		workflowInstance: undefined as never,
		executionId: 'exec-1',
	});

	const makeWorkflowEndCtx = (
		workflow: object,
		mode: WorkflowExecuteMode,
	): WorkflowExecuteAfterContext =>
		({
			type: 'workflowExecuteAfter',
			workflow,
			mode,
			executionId: 'exec-1',
			newStaticData: {},
			runData: {
				status: 'success',
				mode,
				data: { resultData: { runData: {}, pinData: {} } },
			},
		}) as unknown as WorkflowExecuteAfterContext;

	const makeNodeStartCtx = (
		workflow: object,
		mode: WorkflowExecuteMode,
	): NodeExecuteBeforeContext =>
		({
			type: 'nodeExecuteBefore',
			workflow,
			mode,
			nodeName: 'Node1',
			executionId: 'exec-1',
			taskData: { startTime: 0, executionIndex: 0, source: [] },
		}) as unknown as NodeExecuteBeforeContext;

	const makeNodeEndCtx = (workflow: object, mode: WorkflowExecuteMode): NodeExecuteAfterContext =>
		({
			type: 'nodeExecuteAfter',
			workflow,
			mode,
			nodeName: 'Node1',
			executionId: 'exec-1',
			taskData: {
				startTime: 0,
				executionTime: 10,
				executionIndex: 0,
				source: [],
				data: { main: [[{ json: {} }]] },
			},
			executionData: emptyExecutionData,
		}) as unknown as NodeExecuteAfterContext;

	beforeEach(() => {
		vi.clearAllMocks();
		otelSettingsService = makeOtelSettingsService({
			productionExecutionsOnly: true,
			includeNodeSpans: true,
		});
		ownershipService.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-1' } as never);
		traceContextService.get.mockResolvedValue(undefined);
		handler = new OtelLifecycleHandler(
			tracer,
			traceContextService,
			mock<OtelService>(),
			otelSettingsService,
			ownershipService,
			workflowRepository,
			logger,
			licenseState,
			mock<EventService>(),
			customAttributesConfig,
		);
		licenseState.isOtelCustomSpanAttributesLicensed.mockReturnValue(true);
	});

	it('should not start spans for a manual execution when productionExecutionsOnly is true, but still call endWorkflow', async () => {
		await handler.onWorkflowStart(makeWorkflowStartCtx(publishedWorkflow, 'manual'));
		handler.onWorkflowEnd(makeWorkflowEndCtx(publishedWorkflow, 'manual'));
		handler.onNodeStart(makeNodeStartCtx(publishedWorkflow, 'manual'));
		handler.onNodeEnd(makeNodeEndCtx(publishedWorkflow, 'manual'));

		expect(tracer.startWorkflow).not.toHaveBeenCalled();
		expect(traceContextService.persist).not.toHaveBeenCalled();
		expect(tracer.startNode).not.toHaveBeenCalled();
		expect(tracer.endNode).not.toHaveBeenCalled();
		expect(tracer.endWorkflow).toHaveBeenCalled();
	});

	it('should close a span even when settings change to exclude the execution mid-run', async () => {
		otelSettingsService._settings.productionExecutionsOnly = false;
		tracer.startWorkflow.mockReturnValue({ traceparent: '00-abc-def-01' });

		await handler.onWorkflowStart(makeWorkflowStartCtx(publishedWorkflow, 'manual'));
		expect(tracer.startWorkflow).toHaveBeenCalled();

		// Simulate settings change mid-execution
		otelSettingsService._settings.productionExecutionsOnly = true;

		handler.onWorkflowEnd(makeWorkflowEndCtx(publishedWorkflow, 'manual'));
		expect(tracer.endWorkflow).toHaveBeenCalled();
	});

	it.each<WorkflowExecuteMode>(['trigger', 'webhook', 'integrated', 'retry', 'error', 'cli'])(
		'should trace a %s execution when productionExecutionsOnly is true',
		async (mode) => {
			tracer.startWorkflow.mockReturnValue({ traceparent: '00-abc-def-01' });

			await handler.onWorkflowStart(makeWorkflowStartCtx(publishedWorkflow, mode));

			expect(tracer.startWorkflow).toHaveBeenCalled();
			expect(traceContextService.persist).toHaveBeenCalled();
		},
	);

	it('should trace a manual execution when productionExecutionsOnly is false', async () => {
		otelSettingsService._settings.productionExecutionsOnly = false;
		tracer.startWorkflow.mockReturnValue({ traceparent: '00-abc-def-01' });

		await handler.onWorkflowStart(makeWorkflowStartCtx(publishedWorkflow, 'manual'));

		expect(tracer.startWorkflow).toHaveBeenCalled();
	});

	describe('when the context holds a persisted workflow snapshot (scaling worker)', () => {
		it('should trace the workflow even though the snapshot has no published markers', async () => {
			tracer.startWorkflow.mockReturnValue({ traceparent: '00-abc-def-01' });

			await handler.onWorkflowStart(makeWorkflowStartCtx(snapshot, 'webhook'));

			expect(tracer.startWorkflow).toHaveBeenCalled();
			expect(traceContextService.persist).toHaveBeenCalled();
		});

		it('should emit node spans for the snapshot', () => {
			handler.onNodeStart(makeNodeStartCtx(snapshot, 'webhook'));
			handler.onNodeEnd(makeNodeEndCtx(snapshot, 'webhook'));

			expect(tracer.startNode).toHaveBeenCalled();
			expect(tracer.endNode).toHaveBeenCalled();
		});

		it('should still skip a manual execution carried on a snapshot', async () => {
			await handler.onWorkflowStart(makeWorkflowStartCtx(snapshot, 'manual'));

			expect(tracer.startWorkflow).not.toHaveBeenCalled();
		});
	});
});

describe('onReloadOtelConfig', () => {
	const tracer = mock<ExecutionLevelTracer>();
	const otelService = mock<OtelService>();
	const licenseState = mock<LicenseState>();

	function makeHandler() {
		return new OtelLifecycleHandler(
			tracer,
			mock<TraceContextService>(),
			otelService,
			makeOtelSettingsService(),
			mock<OwnershipService>(),
			workflowRepository,
			mock<Logger>(),
			licenseState,
			mock<EventService>(),
			customAttributesConfig,
		);
	}

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('reloads the saved settings without shutting tracing down', async () => {
		const handler = makeHandler();
		otelService.reloadSettings.mockResolvedValue(undefined);

		await handler.onReloadOtelConfig();

		expect(otelService.reloadSettings).toHaveBeenCalledTimes(1);
		expect(otelService.shutdown).not.toHaveBeenCalled();
	});

	it.each(['reload-otel-config', 'pubsub-reconnected'])('runs on %s', (eventName) => {
		const handlers = Container.get(PubSubMetadata)
			.getHandlers()
			.filter(
				({ eventName: name, eventHandlerClass }) =>
					name === eventName && eventHandlerClass.name === 'OtelLifecycleHandler',
			);

		expect(handlers.map(({ methodName }) => methodName)).toEqual(['onReloadOtelConfig']);
	});
});

describe('countOutputItems', () => {
	it('should count items across branches', () => {
		const data = {
			main: [[{ json: { a: 1 } }, { json: { a: 2 } }], [{ json: { b: 1 } }]],
		};

		expect(countOutputItems(data)).toBe(3);
	});

	it('should return 0 when data is undefined', () => {
		expect(countOutputItems(undefined)).toBe(0);
	});

	it('should return 0 when main is empty', () => {
		expect(countOutputItems({ main: [] })).toBe(0);
	});

	it('should handle null branches', () => {
		const data = { main: [null, [{ json: {} }], null] };

		expect(countOutputItems(data)).toBe(1);
	});
});

describe('countInputItems', () => {
	function makeCtx(
		source: NodeExecuteAfterContext['taskData']['source'],
		runData: IRunExecutionData['resultData']['runData'],
	): NodeExecuteAfterContext {
		return {
			type: 'nodeExecuteAfter',
			workflow: {
				id: 'wf',
				name: 'W',
				active: false,
				isArchived: false,
				createdAt: new Date(),
				updatedAt: new Date(),
				activeVersionId: null,
				connections: {},
				nodes: [],
			},
			nodeName: 'TestNode',
			executionId: 'exec-1',
			taskData: {
				startTime: 0,
				executionTime: 10,
				executionIndex: 0,
				source,
			},
			executionData: {
				...emptyExecutionData,
				resultData: { ...emptyExecutionData.resultData, runData },
			},
		} as unknown as NodeExecuteAfterContext;
	}

	it('should count items from a single source', () => {
		const ctx = makeCtx([{ previousNode: 'Trigger', previousNodeRun: 0 }], {
			Trigger: [
				{
					startTime: 0,
					executionTime: 10,
					executionIndex: 0,
					source: [],
					data: { main: [[{ json: { a: 1 } }, { json: { a: 2 } }, { json: { a: 3 } }]] },
				},
			],
		});

		expect(countInputItems(ctx)).toBe(3);
	});

	it('should count items only from the referenced output branch', () => {
		const ctx = makeCtx([{ previousNode: 'IF', previousNodeRun: 0, previousNodeOutput: 1 }], {
			IF: [
				{
					startTime: 0,
					executionTime: 10,
					executionIndex: 0,
					source: [],
					data: {
						main: [
							// Branch 0 (true): 2 items
							[{ json: { matched: true } }, { json: { matched: true } }],
							// Branch 1 (false): 5 items
							[
								{ json: { matched: false } },
								{ json: { matched: false } },
								{ json: { matched: false } },
								{ json: { matched: false } },
								{ json: { matched: false } },
							],
						],
					},
				},
			],
		});

		// Should count only branch 1 (5 items), not branch 0+1 (7 items)
		expect(countInputItems(ctx)).toBe(5);
	});

	it('should sum items from multiple sources', () => {
		const ctx = makeCtx(
			[
				{ previousNode: 'NodeA', previousNodeRun: 0 },
				{ previousNode: 'NodeB', previousNodeRun: 0 },
			],
			{
				NodeA: [
					{
						startTime: 0,
						executionTime: 10,
						executionIndex: 0,
						source: [],
						data: { main: [[{ json: { a: 1 } }, { json: { a: 2 } }]] },
					},
				],
				NodeB: [
					{
						startTime: 0,
						executionTime: 10,
						executionIndex: 0,
						source: [],
						data: { main: [[{ json: { b: 1 } }]] },
					},
				],
			},
		);

		expect(countInputItems(ctx)).toBe(3);
	});

	it('should return 0 when source is empty', () => {
		const ctx = makeCtx([], {});

		expect(countInputItems(ctx)).toBe(0);
	});

	it('should skip null sources', () => {
		const ctx = makeCtx([null as never, { previousNode: 'Trigger', previousNodeRun: 0 }], {
			Trigger: [
				{
					startTime: 0,
					executionTime: 10,
					executionIndex: 0,
					source: [],
					data: { main: [[{ json: {} }]] },
				},
			],
		});

		expect(countInputItems(ctx)).toBe(1);
	});

	it('should return 0 when source node has no run data', () => {
		const ctx = makeCtx([{ previousNode: 'MissingNode', previousNodeRun: 0 }], {});

		expect(countInputItems(ctx)).toBe(0);
	});
});
