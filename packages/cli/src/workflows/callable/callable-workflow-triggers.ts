import { zodSchemaToJsonSchema } from '@n8n/ai-utilities/json-schema';
import {
	INCOMPATIBLE_WORKFLOW_TOOL_BODY_NODE_TYPES,
	SUPPORTED_WORKFLOW_TOOL_TRIGGERS,
	type SupportedCustomMcpWorkflowTrigger,
} from '@n8n/api-types';
import type { WorkflowEntity } from '@n8n/db';
import { isRecord } from '@n8n/utils/is-record';
import {
	CHAT_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	getChildNodes,
	SCHEDULE_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	type IDataObject,
	type INode,
	type IPinData,
} from 'n8n-workflow';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import {
	fieldTypeToZod,
	inferInputSchema,
	listWorkflowInputFields,
	type WorkflowInputFieldDef,
} from './callable-workflow-input';

export type CallableWorkflowTriggerKind =
	| 'executeWorkflow'
	| 'webhook'
	| 'formTrigger'
	| 'chatTrigger'
	| 'scheduleTrigger';

export interface DetectedCallableTrigger {
	node: INode;
	triggerType: CallableWorkflowTriggerKind;
}

export interface CallableTriggerInputField extends WorkflowInputFieldDef {
	description?: string;
}

/** A JSON schema of the tool input. It always describes an object. */
export interface CallableWorkflowInputSchema {
	type: 'object';
	properties?: Record<string, unknown>;
	required?: string[];
	additionalProperties: boolean | Record<string, unknown>;
}

/** A workflow without declared inputs takes any object. */
const OPEN_INPUT_SCHEMA: CallableWorkflowInputSchema = {
	type: 'object',
	additionalProperties: true,
};

/** A trigger that takes no inputs, such as Schedule Trigger. */
const EMPTY_INPUT_SCHEMA: CallableWorkflowInputSchema = {
	type: 'object',
	properties: {},
	additionalProperties: false,
};

const CALLABLE_TRIGGER_KINDS: Record<
	SupportedCustomMcpWorkflowTrigger,
	CallableWorkflowTriggerKind
> = {
	[EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE]: 'executeWorkflow',
	[WEBHOOK_NODE_TYPE]: 'webhook',
	[FORM_TRIGGER_NODE_TYPE]: 'formTrigger',
	[CHAT_TRIGGER_NODE_TYPE]: 'chatTrigger',
	[SCHEDULE_TRIGGER_NODE_TYPE]: 'scheduleTrigger',
};

const WEBHOOK_INPUT_FIELDS: readonly CallableTriggerInputField[] = [
	{ name: 'body', type: 'object', description: 'Request body data' },
	{ name: 'query', type: 'object', description: 'Query string parameters' },
	{ name: 'headers', type: 'object', description: 'HTTP headers' },
];

const CHAT_INPUT_FIELDS: readonly CallableTriggerInputField[] = [
	{ name: 'chatInput', type: 'string', description: 'The message to send to the chat workflow' },
	{
		name: 'sessionId',
		type: 'string',
		description: 'Optional session ID to continue a conversation',
	},
];

function isSupportedTriggerType(type: string): type is SupportedCustomMcpWorkflowTrigger {
	return Object.prototype.hasOwnProperty.call(CALLABLE_TRIGGER_KINDS, type);
}

function isDataObject(value: unknown): value is IDataObject {
	return isRecord(value);
}

/**
 * Finds the entry trigger node for a callable workflow.
 * Skips disabled triggers. When "When Executed by Another Workflow" is allowed and present,
 * it takes priority over other triggers so dual-trigger workflows keep their sub-workflow inputs.
 */
export function findCallableTriggerNode(
	workflow: Pick<WorkflowEntity, 'nodes'>,
	supportedTriggers: readonly SupportedCustomMcpWorkflowTrigger[] = SUPPORTED_WORKFLOW_TOOL_TRIGGERS,
): DetectedCallableTrigger | null {
	const allowed = new Set<string>(supportedTriggers);
	const enabledNodes = (workflow.nodes ?? []).filter((node) => !node.disabled);

	if (allowed.has(EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE)) {
		const subworkflowTrigger = enabledNodes.find(
			(node) => node.type === EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
		);
		if (subworkflowTrigger) {
			return { node: subworkflowTrigger, triggerType: 'executeWorkflow' };
		}
	}

	for (const node of enabledNodes) {
		if (allowed.has(node.type) && isSupportedTriggerType(node.type)) {
			return { node, triggerType: CALLABLE_TRIGGER_KINDS[node.type] };
		}
	}

	return null;
}

/**
 * Checks whether the workflow can run as a callable tool with the given entry triggers.
 * Incompatible body nodes reachable from the chosen trigger take priority over a missing trigger.
 */
export function checkCallableWorkflowCompatibility(
	workflow: Pick<WorkflowEntity, 'nodes' | 'connections'>,
	supportedTriggers: readonly SupportedCustomMcpWorkflowTrigger[] = SUPPORTED_WORKFLOW_TOOL_TRIGGERS,
): 'incompatible_nodes' | 'no_supported_trigger' | null {
	const nodes = workflow.nodes ?? [];
	const trigger = findCallableTriggerNode(workflow, supportedTriggers);

	const reachableNames =
		trigger && workflow.connections
			? new Set([
					trigger.node.name,
					...getChildNodes(workflow.connections, trigger.node.name, 'ALL'),
				])
			: new Set(nodes.map((node) => node.name));

	const incompatibleTypes: readonly string[] = INCOMPATIBLE_WORKFLOW_TOOL_BODY_NODE_TYPES;
	const hasIncompatibleNode = nodes.some(
		(node) =>
			!node.disabled && reachableNames.has(node.name) && incompatibleTypes.includes(node.type),
	);
	if (hasIncompatibleNode) return 'incompatible_nodes';

	if (!trigger) return 'no_supported_trigger';

	return null;
}

interface RawFormField {
	fieldLabel?: unknown;
	fieldName?: unknown;
	fieldType?: unknown;
	fieldValue?: unknown;
	multiselect?: unknown;
}

function readRawFormFields(triggerNode: INode): RawFormField[] {
	const params = triggerNode.parameters ?? {};
	if (params.defineForm === 'json') {
		const jsonOutput = params.jsonOutput;
		if (typeof jsonOutput !== 'string' || jsonOutput.trim().startsWith('=')) return [];
		try {
			const parsed: unknown = JSON.parse(jsonOutput);
			return Array.isArray(parsed) ? parsed.filter(isRecord) : [];
		} catch {
			return [];
		}
	}
	const formFields: unknown = params.formFields;
	if (!isRecord(formFields) || !Array.isArray(formFields.values)) return [];
	return formFields.values.filter(isRecord);
}

/** Mirrors `getFieldIdentifier` in FormTrigger: v2.4+ prefers `fieldName`, earlier falls back to `fieldLabel`. */
function formFieldIdentifier(field: RawFormField, nodeVersion: number): string {
	const fieldName = typeof field.fieldName === 'string' ? field.fieldName : '';
	const fieldLabel = typeof field.fieldLabel === 'string' ? field.fieldLabel : '';
	if (nodeVersion >= 2.4 && fieldName.length > 0) return fieldName;
	return fieldLabel || fieldName;
}

function formFieldInputType(field: RawFormField): string {
	const fieldType = typeof field.fieldType === 'string' ? field.fieldType : 'text';
	switch (fieldType) {
		case 'number':
			return 'number';
		case 'checkbox':
			return 'array';
		case 'dropdown':
			return field.multiselect === true ? 'array' : 'string';
		case 'file':
			return 'any';
		default:
			return 'string';
	}
}

function listFormTriggerInputFields(triggerNode: INode): CallableTriggerInputField[] {
	const seen = new Set<string>();
	const fields: CallableTriggerInputField[] = [];
	for (const raw of readRawFormFields(triggerNode)) {
		if (raw.fieldType === 'html') continue;
		const name = formFieldIdentifier(raw, triggerNode.typeVersion);
		if (!name || seen.has(name)) continue;
		seen.add(name);
		fields.push({ name, type: formFieldInputType(raw) });
	}
	return fields;
}

function getFormHiddenFieldDefaults(triggerNode: INode): IDataObject {
	const defaults: IDataObject = {};
	for (const raw of readRawFormFields(triggerNode)) {
		if (raw.fieldType !== 'hiddenField') continue;
		const name = formFieldIdentifier(raw, triggerNode.typeVersion);
		if (!name || typeof raw.fieldValue !== 'string' || raw.fieldValue.length === 0) continue;
		Object.defineProperty(defaults, name, {
			value: raw.fieldValue,
			enumerable: true,
			writable: true,
			configurable: true,
		});
	}
	return defaults;
}

/** Declared input fields for a supported callable trigger. */
export function listCallableTriggerInputFields(
	trigger: DetectedCallableTrigger,
): CallableTriggerInputField[] {
	switch (trigger.triggerType) {
		case 'executeWorkflow':
			return listWorkflowInputFields(trigger.node);
		case 'webhook':
			return [...WEBHOOK_INPUT_FIELDS];
		case 'formTrigger':
			return listFormTriggerInputFields(trigger.node);
		case 'chatTrigger':
			return [...CHAT_INPUT_FIELDS];
		case 'scheduleTrigger':
			return [];
	}
}

function schemaFromFields(fields: CallableTriggerInputField[]): z.ZodObject<z.ZodRawShape> | null {
	const shape: z.ZodRawShape = {};
	for (const field of fields) {
		shape[field.name] = fieldTypeToZod(field.type, field.description ?? field.name);
	}
	return Object.keys(shape).length > 0 ? z.object(shape) : null;
}

export function inferCallableTriggerInputSchema(
	trigger: DetectedCallableTrigger,
): z.ZodObject<z.ZodRawShape> {
	switch (trigger.triggerType) {
		case 'executeWorkflow':
			return inferInputSchema(trigger.node, 'executeWorkflow');
		case 'scheduleTrigger':
			return z.object({});
		case 'webhook':
		case 'chatTrigger':
		case 'formTrigger':
			return (
				schemaFromFields(listCallableTriggerInputFields(trigger)) ??
				z.object({}).catchall(z.unknown())
			);
	}
}

export function toCallableTriggerInputJsonSchema(
	trigger: DetectedCallableTrigger,
): CallableWorkflowInputSchema {
	if (trigger.triggerType === 'scheduleTrigger') return EMPTY_INPUT_SCHEMA;
	if (listCallableTriggerInputFields(trigger).length === 0) return OPEN_INPUT_SCHEMA;
	const generated: unknown = zodSchemaToJsonSchema(inferCallableTriggerInputSchema(trigger));
	if (!isRecord(generated) || !isRecord(generated.properties)) return OPEN_INPUT_SCHEMA;
	const { properties, required, additionalProperties } = generated;
	return {
		type: 'object',
		properties,
		...(Array.isArray(required) && required.length > 0 ? { required: required.map(String) } : {}),
		additionalProperties:
			typeof additionalProperties === 'boolean' || isRecord(additionalProperties)
				? additionalProperties
				: true,
	};
}

/** Builds the trigger pin data matching what each trigger emits in a normal run. */
export async function buildCallableTriggerPinData(
	trigger: DetectedCallableTrigger,
	parsedInput: IDataObject,
	workflow: Pick<WorkflowEntity, 'settings'>,
): Promise<IPinData> {
	const nodeName = trigger.node.name;

	switch (trigger.triggerType) {
		case 'executeWorkflow':
			return { [nodeName]: [{ json: parsedInput }] };

		case 'webhook':
			return {
				[nodeName]: [
					{
						json: {
							headers: isDataObject(parsedInput.headers) ? parsedInput.headers : {},
							params: {},
							query: isDataObject(parsedInput.query) ? parsedInput.query : {},
							body: isDataObject(parsedInput.body) ? parsedInput.body : {},
						},
					},
				],
			};

		case 'formTrigger': {
			const hiddenDefaults = getFormHiddenFieldDefaults(trigger.node);
			const submittedFields: IDataObject = {};
			for (const [key, value] of Object.entries(parsedInput)) {
				if (value !== undefined) {
					Object.defineProperty(submittedFields, key, {
						value,
						enumerable: true,
						writable: true,
						configurable: true,
					});
				}
			}
			return {
				[nodeName]: [
					{
						json: {
							submittedAt: new Date().toISOString(),
							formMode: 'mcp',
							...hiddenDefaults,
							...submittedFields,
						},
					},
				],
			};
		}

		case 'chatTrigger': {
			const sessionId =
				typeof parsedInput.sessionId === 'string' && parsedInput.sessionId.trim() !== ''
					? parsedInput.sessionId.trim()
					: `mcp-session-${randomUUID()}`;
			const chatInput = typeof parsedInput.chatInput === 'string' ? parsedInput.chatInput : '';
			return {
				[nodeName]: [
					{
						json: {
							sessionId,
							action: 'sendMessage',
							chatInput,
						},
					},
				],
			};
		}

		case 'scheduleTrigger': {
			const moment = (await import('moment-timezone')).default;
			const configuredTz = workflow.settings?.timezone;
			const workflowTimezone =
				typeof configuredTz === 'string' && configuredTz.length > 0 && moment.tz.zone(configuredTz)
					? configuredTz
					: undefined;
			const timezone =
				workflowTimezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
			const momentTz = moment.tz(timezone);
			return {
				[nodeName]: [
					{
						json: {
							timestamp: momentTz.toISOString(true),
							'Readable date': momentTz.format('MMMM Do YYYY, h:mm:ss a'),
							'Readable time': momentTz.format('h:mm:ss a'),
							'Day of week': momentTz.format('dddd'),
							Year: momentTz.format('YYYY'),
							Month: momentTz.format('MMMM'),
							'Day of month': momentTz.format('DD'),
							Hour: momentTz.format('HH'),
							Minute: momentTz.format('mm'),
							Second: momentTz.format('ss'),
							Timezone: `${timezone} (UTC${momentTz.format('Z')})`,
						},
					},
				],
			};
		}
	}
}
