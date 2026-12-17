import { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import { testDb, testModules } from '@n8n/backend-test-utils';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { WorkflowEntity } from '@n8n/db';
import { ExecutionRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { propagation } from '@opentelemetry/api';
import { readFileSync } from 'fs';
import { InstanceSettings, UnrecognizedNodeTypeError } from 'n8n-core';
import { DebugHelper } from 'n8n-nodes-base/nodes/DebugHelper/DebugHelper.node';
import { ManualTrigger } from 'n8n-nodes-base/nodes/ManualTrigger/ManualTrigger.node';
import { createRunExecutionData } from 'n8n-workflow';
import { UnexpectedError } from '@n8n/errors';
import type {
	ExecutionStatus,
	IDataObject,
	INodeType,
	INodeTypeData,
	NodeLoadingDetails,
} from 'n8n-workflow';
import path from 'path';

import { ActiveExecutions } from '@/active-executions';
import { JobProcessor } from '@/scaling/job-processor';
import type { Job } from '@/scaling/scaling.types';
import { DEFAULT_OUTBOUND_PROPAGATOR } from '@/observability/outbound-propagator';
import { WorkflowRunner } from '@/workflow-runner';
import * as utils from '@test-integration/utils';

import { OtelTestProvider } from './otel-test-provider';
import { admissionFor } from '@test/admission';

import { TestNodeWithTracing } from './test-node-with-tracing';
import { TestEngineRequestCaller, TestSubNode, TestSubNodeCaller } from './test-sub-node';
import { OtelSettingsService } from '../../otel-settings.service';
import { OtelConfig } from '../../otel.config';
import type { TracingContext } from '../../tracing-context';

const BASE_DIR = path.resolve(__dirname, '../../../../../..');

function loadNodesFromDist(nodeNames: string[]): INodeTypeData {
	const nodeTypes: INodeTypeData = {};
	const knownNodes = JSON.parse(
		readFileSync(path.join(BASE_DIR, 'nodes-base/dist/known/nodes.json'), 'utf-8'),
	) as Record<string, NodeLoadingDetails>;

	for (const nodeName of nodeNames) {
		const loadInfo = knownNodes[nodeName.replace('n8n-nodes-base.', '')];
		if (!loadInfo) {
			throw new UnrecognizedNodeTypeError('n8n-nodes-base', nodeName);
		}
		const nodeDistPath = path.join(BASE_DIR, 'nodes-base', loadInfo.sourcePath);
		const node = new (require(nodeDistPath)[loadInfo.className])() as INodeType;
		nodeTypes[nodeName] = { sourcePath: '', type: node };
	}

	return nodeTypes;
}

export async function initOtelTestEnvironment() {
	const otel = OtelTestProvider.create();

	await testModules.loadModules(['otel']);
	await testDb.init();

	const config = Container.get(OtelConfig);
	config.includeNodeSpans = true;
	config.injectOutbound = true;

	await Container.get(OtelSettingsService).loadSettings();
	await Container.get(ModuleRegistry).initModules('main');
	Container.get(LicenseState).setLicenseProvider({
		isLicensed: (feature) => feature === LICENSE_FEATURES.OTEL_CUSTOM_SPAN_ATTRIBUTES,
		getValue: () => undefined,
		isEnterprisePlan: () => false,
	});
	const distNodes = loadNodesFromDist([
		'n8n-nodes-base.executeWorkflow',
		'n8n-nodes-base.executeWorkflowTrigger',
		'n8n-nodes-base.wait',
	]);
	await utils.initNodeTypes({
		'n8n-nodes-base.manualTrigger': { type: new ManualTrigger(), sourcePath: '' },
		'n8n-nodes-base.debugHelper': { type: new DebugHelper(), sourcePath: '' },
		'n8n-nodes-base.tracingTestNode': { type: new TestNodeWithTracing(), sourcePath: '' },
		'n8n-nodes-base.subNodeCallerTestNode': { type: new TestSubNodeCaller(), sourcePath: '' },
		'n8n-nodes-base.engineRequestCallerTestNode': {
			type: new TestEngineRequestCaller(),
			sourcePath: '',
		},
		'n8n-nodes-base.subNodeTestNode': { type: new TestSubNode(), sourcePath: '' },
		...distNodes,
	});
	await utils.initBinaryDataService();

	Container.get(InstanceSettings).markAsLeader();

	propagation.setGlobalPropagator(DEFAULT_OUTBOUND_PROPAGATOR);

	return {
		otel,
		workflowRunner: Container.get(WorkflowRunner),
		executionRepository: Container.get(ExecutionRepository),
	};
}

export async function terminateOtelTestEnvironment(otel: OtelTestProvider) {
	propagation.disable();
	await otel.shutdown();
	await testDb.terminate();
}

export function saveAndSetEnv(vars: Record<string, string>): Record<string, string | undefined> {
	const saved: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(vars)) {
		saved[key] = process.env[key];
		process.env[key] = value;
	}
	return saved;
}

export function restoreEnv(saved: Record<string, string | undefined>) {
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = value;
		}
	}
}

export async function executeWorkflow(
	workflowRunner: WorkflowRunner,
	workflow: WorkflowEntity,
	projectId: string,
	options: {
		mode?: 'webhook' | 'trigger' | 'manual' | 'retry';
		retryOf?: string;
		tracingContext?: TracingContext;
		triggerData?: IDataObject;
	} = {},
): Promise<string> {
	const { mode = 'webhook', retryOf, tracingContext, triggerData } = options;

	return await workflowRunner.run(
		{
			workflowData: workflow,
			projectId,
			executionMode: mode,
			executionData: createTriggerExecutionData(workflow, triggerData),
			retryOf,
			tracingContext,
		},
		true,
	);
}

export async function executeWorkflowOnWorker(
	workflow: WorkflowEntity,
	projectId: string,
	options: { tracingContext?: TracingContext } = {},
): Promise<string> {
	const executionId = await Container.get(ActiveExecutions).addNewRun(
		{
			workflowData: workflow,
			projectId,
			executionMode: 'trigger',
			executionData: createTriggerExecutionData(workflow),
			tracingContext: options.tracingContext,
		},
		await admissionFor(workflow.id),
	);

	const job = {
		id: `job-${executionId}`,
		data: { executionId, workflowId: workflow.id, loadStaticData: false },
		progress: vi.fn(),
	} as unknown as Job;
	try {
		await Container.get(JobProcessor).processJob(job);
	} finally {
		Container.get(ActiveExecutions).finalizeExecution(executionId);
	}

	return executionId;
}

function createTriggerExecutionData(workflow: WorkflowEntity, triggerData?: IDataObject) {
	const triggerNode = workflow.nodes.find((n) => n.type === 'n8n-nodes-base.manualTrigger')!;
	return createRunExecutionData({
		executionData: {
			nodeExecutionStack: [
				{
					node: triggerNode,
					data: { main: [[{ json: triggerData ?? {}, pairedItem: { item: 0 } }]] },
					source: null,
				},
			],
		},
		startData: {
			startNodes: [{ name: triggerNode.name, sourceData: null }],
		},
	});
}

export async function waitForExecution(
	executionRepository: ExecutionRepository,
	executionId: string,
	timeout = 10_000,
): Promise<void> {
	const start = Date.now();
	while (Date.now() - start < timeout) {
		const execution = await executionRepository.findOneBy({ id: executionId });
		if (execution?.stoppedAt) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`Execution ${executionId} did not complete within ${timeout}ms`);
}

/** `waitForExecution` is unusable for parked executions: `stoppedAt` is already set. */
export async function waitForExecutionStatus(
	executionRepository: ExecutionRepository,
	executionId: string,
	status: ExecutionStatus,
	timeout = 10_000,
): Promise<void> {
	const start = Date.now();
	let lastSeen: ExecutionStatus | undefined;
	while (Date.now() - start < timeout) {
		const execution = await executionRepository.findOneBy({ id: executionId });
		lastSeen = execution?.status;
		if (lastSeen === status) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new UnexpectedError(
		`Execution ${executionId} did not reach status "${status}" within ${timeout}ms (last status: ${lastSeen})`,
	);
}
