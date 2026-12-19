import { Container } from '@n8n/di';
import { resolveSampleFileMarkers } from '@n8n/instance-ai';
import { isRecord } from '@n8n/utils/is-record';
import {
	BINARY_IN_JSON_PROPERTY,
	BINARY_MODE_COMBINED,
	CHAT_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	type IBinaryKeyData,
	type IDataObject,
	type INode,
	type IRunExecutionData,
	type IPinData,
	SCHEDULE_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	type WorkflowExecutionMockDataSource,
	type WorkflowSettingsBinaryMode,
} from 'n8n-workflow';

import { isExecutionIdV2 } from '@/executions/execution-id';
import { ExecutionPersistence } from '@/executions/execution-persistence';

import { createTriggerExecutionData } from './trigger-run-data';

export interface InstanceAiRunPinDataPlan {
	runPinData?: IPinData;
	nonVerificationPinData: IPinData;
	verificationPinData: IPinData;
	mockDataSources: WorkflowExecutionMockDataSource[];
	startNodeName?: string;
	triggerItems?: IPinData[string];
	triggerExecutionData?: IRunExecutionData;
}

export function buildInstanceAiRunPinDataPlan(args: {
	workflowPinData: IPinData;
	verificationPinData?: Record<string, unknown[]>;
	inputData?: Record<string, unknown>;
	/** Binary data for the trigger item. With binary data, the trigger output is injected also without `inputData`. */
	binary?: IBinaryKeyData;
	/** The binary mode of the workflow. It decides where the trigger item carries `binary`. */
	binaryMode?: WorkflowSettingsBinaryMode;
	triggerNode?: INode;
}): InstanceAiRunPinDataPlan {
	const workflowPinData = args.workflowPinData;
	const inputData = args.inputData ?? (args.binary ? {} : undefined);
	const verificationPinData = sdkPinDataToRuntime(args.verificationPinData);
	const basePinData = { ...workflowPinData, ...verificationPinData };
	let nonVerificationPinData = { ...workflowPinData };
	const mockDataSources: WorkflowExecutionMockDataSource[] = [];

	if (inputData && args.triggerNode) {
		mockDataSources.push('trigger_input');
	}

	if (Object.keys(verificationPinData).length > 0) {
		mockDataSources.push('verification_pin_data');
	}

	if (Object.keys(workflowPinData).length > 0) {
		mockDataSources.push('workflow_pin_data');
	}

	if (inputData && args.triggerNode) {
		const triggerPinData = getPinDataForTrigger(args.triggerNode, inputData);
		const firstItem = triggerPinData[args.triggerNode.name]?.[0];
		if (firstItem && args.binary) addTriggerBinary(firstItem, args.binary, args.binaryMode);
		const runPinData = { ...basePinData, ...triggerPinData };
		nonVerificationPinData = { ...nonVerificationPinData, ...triggerPinData };
		const triggerItems = triggerPinData[args.triggerNode.name];

		return {
			runPinData,
			nonVerificationPinData,
			verificationPinData,
			mockDataSources,
			startNodeName: args.triggerNode.name,
			triggerItems,
			triggerExecutionData: createTriggerExecutionData({
				triggerNode: args.triggerNode,
				pinData: runPinData,
				triggerItems,
			}),
		};
	}

	const runPinData = Object.keys(basePinData).length > 0 ? basePinData : undefined;

	return {
		runPinData,
		nonVerificationPinData,
		verificationPinData,
		mockDataSources,
		triggerExecutionData: args.triggerNode
			? createTriggerExecutionData({ triggerNode: args.triggerNode, pinData: runPinData })
			: undefined,
	};
}

/**
 * Convert SDK pinData (Record<string, IDataObject[]>) to runtime format (IPinData).
 * SDK stores plain objects; runtime wraps each item in { json: item }. Sample-file
 * markers become real file data, so a fixture never carries hand-written bytes.
 *
 * Built with `Object.fromEntries` so every node name keeps its own entry:
 * node names are free-form, and a few of them do not survive being assigned
 * as a plain object key, which would silently unpin that node for the run.
 */
export function sdkPinDataToRuntime(pinData: Record<string, unknown[]> | undefined): IPinData {
	if (!pinData) return {};
	return Object.fromEntries(
		Object.entries(pinData).map(([nodeName, items]) => [
			nodeName,
			items.map((item) => resolveSampleFileMarkers(item)),
		]),
	);
}

/**
 * Give the trigger item its files where the workflow's nodes look for them.
 * Pinned items skip the engine step that moves stored binaries into the JSON
 * in combined binary mode, so do the same here.
 */
function addTriggerBinary(
	item: IPinData[string][number],
	binary: IBinaryKeyData,
	binaryMode: WorkflowSettingsBinaryMode | undefined,
) {
	if (binaryMode !== BINARY_MODE_COMBINED) {
		item.binary = binary;
		return;
	}
	const existing = item.json[BINARY_IN_JSON_PROPERTY];
	item.json[BINARY_IN_JSON_PROPERTY] = {
		...(isRecord(existing) ? existing : {}),
		...binary,
	};
}

export async function pruneUnreachedVerificationPinData(args: {
	executionId: string;
	verificationPinData: IPinData;
	nonVerificationPinData: IPinData;
	executedNodeNames?: string[];
}) {
	const { executionId, verificationPinData, nonVerificationPinData, executedNodeNames } = args;
	const verificationNodeNames = Object.keys(verificationPinData);
	if (verificationNodeNames.length === 0) return;
	// An engine v2 run is stored only on the data plane, and the data plane has
	// no API to update a stored run. So a v2 run keeps the verification pin data
	// of the nodes it did not reach.
	if (isExecutionIdV2(executionId)) return;

	const executionPersistence = Container.get(ExecutionPersistence);
	const execution = await executionPersistence.findSingleExecution(executionId, {
		includeData: true,
		unflattenData: true,
	});
	const executionData = execution?.data;
	const resultData = executionData?.resultData;
	const persistedPinData = resultData?.pinData;
	if (!executionData || !resultData || !persistedPinData) return;

	const nextPinData = getPrunedVerificationPinData({
		persistedPinData,
		verificationPinData,
		nonVerificationPinData,
		reachedNodeNames: executedNodeNames ?? Object.keys(resultData.runData ?? {}),
	});
	if (!nextPinData) return;

	const nextExecutionData: IRunExecutionData = {
		...executionData,
		resultData: {
			...resultData,
			pinData: nextPinData,
		},
	};

	await executionPersistence.updateExistingExecution(executionId, {
		data: nextExecutionData,
	});
}

export function getPrunedVerificationPinData(args: {
	persistedPinData: IPinData;
	verificationPinData: IPinData;
	nonVerificationPinData: IPinData;
	reachedNodeNames: string[];
}): IPinData | undefined {
	const reachedNodeNames = new Set(args.reachedNodeNames);
	let nextPinData: IPinData | undefined;

	for (const nodeName of Object.keys(args.verificationPinData)) {
		// Every lookup here is guarded: a node name can match a property that
		// plain objects already carry, and a bare read would return that value
		// instead of missing.
		if (reachedNodeNames.has(nodeName) || !Object.hasOwn(args.persistedPinData, nodeName)) continue;

		nextPinData ??= { ...args.persistedPinData };
		const preservedPinData = Object.hasOwn(args.nonVerificationPinData, nodeName)
			? args.nonVerificationPinData[nodeName]
			: undefined;
		if (preservedPinData) {
			// defineProperty, so the entry always lands under the node's own name
			Object.defineProperty(nextPinData, nodeName, {
				value: preservedPinData,
				enumerable: true,
				writable: true,
				configurable: true,
			});
		} else {
			delete nextPinData[nodeName];
		}
	}

	return nextPinData;
}

function validateInputDataShape(node: INode, inputData: Record<string, unknown>): void {
	if (node.type !== FORM_TRIGGER_NODE_TYPE) return;

	const formFieldsValue = inputData.formFields;
	const looksWrapped = typeof formFieldsValue === 'object' && formFieldsValue !== null;
	if (looksWrapped) {
		throw new Error(
			'workflow_builder_verify_built_workflow: inputData for a Form Trigger must be a flat field map ' +
				'(e.g. {name: "Alice", email: "a@b.c"}), NOT wrapped in `formFields`. ' +
				'The production Form Trigger emits fields directly on $json, so downstream ' +
				'expressions like $json.name are correct. Re-run with the flat shape.',
		);
	}
}

function toWorkflowJsonValue(value: unknown): IDataObject[string] {
	if (value === null || value === undefined) return value;

	switch (typeof value) {
		case 'string':
		case 'number':
		case 'boolean':
		case 'object':
			return value;
		default:
			return String(value);
	}
}

/** Construct proper pin data per trigger type. */
function getPinDataForTrigger(node: INode, inputData: Record<string, unknown>): IPinData {
	validateInputDataShape(node, inputData);

	switch (node.type) {
		case CHAT_TRIGGER_NODE_TYPE:
			return {
				[node.name]: [
					{
						json: {
							sessionId: `instance-ai-${Date.now()}`,
							action: 'sendMessage',
							chatInput:
								typeof inputData.chatInput === 'string'
									? inputData.chatInput
									: JSON.stringify(inputData),
						},
					},
				],
			};

		case FORM_TRIGGER_NODE_TYPE:
			return {
				[node.name]: [
					{
						json: {
							submittedAt: new Date().toISOString(),
							formMode: 'instanceAi',
							...inputData,
						},
					},
				],
			};

		case WEBHOOK_NODE_TYPE: {
			const envelopeKeys = new Set(['body', 'headers', 'query', 'params']);
			const inputKeys = Object.keys(inputData);
			const looksLikeEnvelope =
				inputKeys.length > 0 && inputKeys.every((key) => envelopeKeys.has(key));
			const body = looksLikeEnvelope
				? Object.hasOwn(inputData, 'body')
					? toWorkflowJsonValue(inputData.body)
					: {}
				: inputData;
			const headers =
				looksLikeEnvelope && typeof inputData.headers === 'object' && inputData.headers !== null
					? (inputData.headers as Record<string, unknown>)
					: {};
			const query =
				looksLikeEnvelope && typeof inputData.query === 'object' && inputData.query !== null
					? (inputData.query as Record<string, unknown>)
					: {};
			const params =
				looksLikeEnvelope && typeof inputData.params === 'object' && inputData.params !== null
					? (inputData.params as Record<string, unknown>)
					: {};
			return {
				[node.name]: [
					{
						json: { headers, query, params, body },
					},
				],
			};
		}

		case SCHEDULE_TRIGGER_NODE_TYPE: {
			const now = new Date();
			return {
				[node.name]: [
					{
						json: {
							timestamp: now.toISOString(),
							'Readable date': now.toLocaleString(),
							'Day of week': now.toLocaleDateString('en-US', { weekday: 'long' }),
							Year: String(now.getFullYear()),
							Month: now.toLocaleDateString('en-US', { month: 'long' }),
							'Day of month': String(now.getDate()).padStart(2, '0'),
							Hour: String(now.getHours()).padStart(2, '0'),
							Minute: String(now.getMinutes()).padStart(2, '0'),
							Second: String(now.getSeconds()).padStart(2, '0'),
						},
					},
				],
			};
		}

		default:
			return {
				[node.name]: [{ json: inputData as never }],
			};
	}
}
