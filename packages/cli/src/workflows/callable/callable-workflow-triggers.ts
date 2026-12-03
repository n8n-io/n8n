import { zodSchemaToJsonSchema } from '@n8n/ai-utilities/json-schema';
import {
	INCOMPATIBLE_WORKFLOW_TOOL_BODY_NODE_TYPES,
	SUPPORTED_WORKFLOW_TOOL_TRIGGERS,
	type SupportedCustomMcpWorkflowTrigger,
} from '@n8n/api-types';
import type { WorkflowEntity } from '@n8n/db';
import { isRecord } from '@n8n/utils/is-record';
import get from 'lodash/get';
import {
	CHAT_NODE_TYPE,
	CHAT_TOOL_NODE_TYPE,
	CHAT_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE,
	FORM_TRIGGER_NODE_TYPE,
	getExecutableNodeNames,
	mapConnectionsByDestination,
	RESPOND_TO_WEBHOOK_NODE_TYPE,
	SCHEDULE_TRIGGER_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	type IDataObject,
	type IExecuteResponsePromiseData,
	type INode,
	type IPinData,
} from 'n8n-workflow';
import { createHash, randomUUID } from 'node:crypto';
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
	required?: boolean;
	/** The text of the field in the trigger, when the input name differs from it. */
	label?: string;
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
	{ name: 'body', type: 'any', description: 'Request body data' },
	{ name: 'query', type: 'object', description: 'Query string parameters' },
	{ name: 'headers', type: 'object', description: 'HTTP headers' },
];

const CHAT_INPUT_FIELDS: readonly CallableTriggerInputField[] = [
	{
		name: 'chatInput',
		type: 'string',
		description: 'The message to send to the chat workflow',
		required: true,
	},
	{
		name: 'sessionId',
		type: 'string',
		description: 'Optional session ID to continue a conversation',
	},
];

const VALID_SCHEMA_KEY_REGEX = /^[a-zA-Z0-9_.-]{1,64}$/;
const MAX_SCHEMA_KEY_LENGTH = 64;
const SCHEMA_KEY_HASH_LENGTH = 8;
const MAX_SCHEMA_KEY_HASH_LENGTH = 56;
const RESERVED_SCHEMA_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isDataObject(value: unknown): value is IDataObject {
	return isRecord(value);
}

function getChatTriggerResponseMode(triggerNode: INode): string | undefined {
	const options: unknown = triggerNode.parameters?.options;
	return isRecord(options) && typeof options.responseMode === 'string'
		? options.responseMode
		: undefined;
}

/**
 * Finds the entry trigger node for a callable workflow.
 * When "When Executed by Another Workflow" is allowed and present, it takes priority over other
 * triggers — including when disabled, matching `detectTriggerNode` so existing tools do not
 * silently switch triggers or become unavailable. Other triggers skip disabled nodes. Between
 * other triggers, the order of `supportedTriggers` decides.
 */
export function findCallableTriggerNode(
	workflow: Pick<WorkflowEntity, 'nodes'>,
	supportedTriggers: readonly SupportedCustomMcpWorkflowTrigger[] = SUPPORTED_WORKFLOW_TOOL_TRIGGERS,
): DetectedCallableTrigger | null {
	const nodes = workflow.nodes ?? [];
	const enabledNodes = nodes.filter((node) => !node.disabled);

	if (supportedTriggers.includes(EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE)) {
		const subworkflowTrigger =
			enabledNodes.find((node) => node.type === EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE) ??
			nodes.find((node) => node.type === EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE);
		if (subworkflowTrigger) {
			return { node: subworkflowTrigger, triggerType: 'executeWorkflow' };
		}
	}

	// The declared order of the supported triggers decides, not the order of the nodes, so that a
	// delete and re-add or a paste does not switch the trigger.
	for (const type of supportedTriggers) {
		if (type === EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE) continue;
		const node = enabledNodes.find((candidate) => candidate.type === type);
		if (node) return { node, triggerType: CALLABLE_TRIGGER_KINDS[type] };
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

	// The main closure of the trigger plus the sub-nodes (tools, models) attached to it.
	const reachableNames =
		trigger && workflow.connections
			? getExecutableNodeNames(
					workflow.connections,
					mapConnectionsByDestination(workflow.connections),
					trigger.node.name,
				)
			: new Set(nodes.map((node) => node.name));

	const incompatibleTypes: string[] = [...INCOMPATIBLE_WORKFLOW_TOOL_BODY_NODE_TYPES];
	if (trigger?.triggerType === 'chatTrigger') {
		// Respond to Chat and its tool form suspend the execution into waiting with no MCP resume path.
		incompatibleTypes.push(CHAT_NODE_TYPE, CHAT_TOOL_NODE_TYPE);
		if (getChatTriggerResponseMode(trigger.node) === 'responseNodes') {
			incompatibleTypes.push(RESPOND_TO_WEBHOOK_NODE_TYPE);
		}
	}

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

interface ResolvedFormField {
	schemaKey: string;
	rawIdentifier: string;
	type: string;
	description?: string;
	/** The label that the form shows, when the schema key differs from it. */
	label?: string;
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

function shortSchemaKeyHash(rawIdentifier: string, length = SCHEMA_KEY_HASH_LENGTH): string {
	return createHash('sha256').update(rawIdentifier).digest('hex').slice(0, length);
}

/**
 * Produces a deterministic, order-independent base key matching `^[a-zA-Z0-9_.-]{1,64}$`
 * and avoiding reserved object prototype keys.
 */
function baseFormFieldKey(rawIdentifier: string): string {
	if (VALID_SCHEMA_KEY_REGEX.test(rawIdentifier) && !RESERVED_SCHEMA_KEYS.has(rawIdentifier)) {
		return rawIdentifier;
	}

	const cleaned = rawIdentifier
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^a-zA-Z0-9_.-]+/g, '_')
		.replace(/^_+|_+$/g, '');

	if (cleaned && !RESERVED_SCHEMA_KEYS.has(cleaned)) {
		return cleaned.slice(0, MAX_SCHEMA_KEY_LENGTH);
	}

	return `field_${shortSchemaKeyHash(rawIdentifier)}`;
}

function appendSchemaKeyHashSuffix(
	base: string,
	rawIdentifier: string,
	hashLength: number,
): string {
	const suffix = `_${shortSchemaKeyHash(rawIdentifier, hashLength)}`;
	const prefix = base.slice(0, MAX_SCHEMA_KEY_LENGTH - suffix.length);
	return `${prefix}${suffix}`;
}

/**
 * Assigns every distinct raw form identifier a schema key matching `^[a-zA-Z0-9_.-]{1,64}$`.
 * Keys derive only from the raw identifiers (never from form position), so reordering or
 * inserting fields cannot shift saved tool input settings onto another field.
 */
function computeFormFieldSchemaKeys(rawIdentifiers: readonly string[]): Map<string, string> {
	const baseKeys = new Map<string, string>();
	const keys = new Map<string, string>();

	for (const raw of rawIdentifiers) {
		const base = baseFormFieldKey(raw);
		baseKeys.set(raw, base);
		keys.set(raw, base);
	}

	let hashLength = SCHEMA_KEY_HASH_LENGTH;
	while (true) {
		const groups = new Map<string, string[]>();
		for (const [raw, key] of keys) {
			const group = groups.get(key);
			if (group) {
				group.push(raw);
			} else {
				groups.set(key, [raw]);
			}
		}

		const collisions = [...groups.values()].filter((group) => group.length > 1);
		if (collisions.length === 0) break;

		if (hashLength <= MAX_SCHEMA_KEY_HASH_LENGTH) {
			for (const group of collisions) {
				for (const raw of group) {
					const base = baseKeys.get(raw) ?? 'field';
					keys.set(raw, appendSchemaKeyHashSuffix(base, raw, hashLength));
				}
			}
			hashLength += 4;
		} else {
			// Theoretical fallback if two distinct identifiers share a 224-bit SHA-256 prefix:
			// sort by rawIdentifier so disambiguation remains independent of form order.
			const usedKeys = new Set(keys.values());
			for (const group of collisions) {
				for (const raw of [...group].sort()) {
					const base = baseKeys.get(raw) ?? 'field';
					let n = 1;
					let candidate: string;
					do {
						const suffix = `_${n}`;
						candidate = `${base.slice(0, MAX_SCHEMA_KEY_LENGTH - suffix.length)}${suffix}`;
						n++;
					} while (usedKeys.has(candidate) || RESERVED_SCHEMA_KEYS.has(candidate));
					usedKeys.add(candidate);
					keys.set(raw, candidate);
				}
			}
			break;
		}
	}

	return keys;
}

function resolveFormTriggerFields(triggerNode: INode): ResolvedFormField[] {
	const seenRaw = new Set<string>();
	const kept: Array<{ rawIdentifier: string; raw: RawFormField }> = [];
	for (const raw of readRawFormFields(triggerNode)) {
		if (raw.fieldType === 'html') continue;
		const rawIdentifier = formFieldIdentifier(raw, triggerNode.typeVersion);
		if (!rawIdentifier || seenRaw.has(rawIdentifier)) continue;
		seenRaw.add(rawIdentifier);
		kept.push({ rawIdentifier, raw });
	}

	const schemaKeys = computeFormFieldSchemaKeys(kept.map((item) => item.rawIdentifier));
	return kept.map(({ rawIdentifier, raw }) => {
		const schemaKey = schemaKeys.get(rawIdentifier) ?? baseFormFieldKey(rawIdentifier);
		const fieldLabel = typeof raw.fieldLabel === 'string' ? raw.fieldLabel.trim() : '';
		const label = fieldLabel || rawIdentifier;
		return {
			schemaKey,
			rawIdentifier,
			type: formFieldInputType(raw),
			...(schemaKey !== rawIdentifier ? { description: rawIdentifier } : {}),
			...(label !== schemaKey ? { label } : {}),
		};
	});
}

function listFormTriggerInputFields(triggerNode: INode): CallableTriggerInputField[] {
	return resolveFormTriggerFields(triggerNode).map(({ schemaKey, type, description, label }) => ({
		name: schemaKey,
		type,
		...(description ? { description } : {}),
		...(label ? { label } : {}),
	}));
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

/** The label of each input whose name differs from its text in the trigger, by input name. */
export function listCallableTriggerInputLabels(
	trigger: DetectedCallableTrigger,
): Record<string, string> | undefined {
	const entries = listCallableTriggerInputFields(trigger).flatMap((field) =>
		field.label ? [[field.name, field.label] as const] : [],
	);
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function requiredFieldTypeToZod(type: string | undefined, label: string): z.ZodTypeAny {
	switch (type) {
		case 'number':
			return z.number().describe(label);
		case 'boolean':
			return z.boolean().describe(label);
		case 'array':
			return z.array(z.unknown()).describe(label);
		case 'object':
			return z.record(z.unknown()).describe(label);
		case 'any':
			return z.unknown().describe(label);
		default:
			return z.string().trim().min(1).describe(label);
	}
}

function schemaFromFields(fields: CallableTriggerInputField[]): z.ZodObject<z.ZodRawShape> | null {
	const shape: z.ZodRawShape = {};
	for (const field of fields) {
		const label = field.description ?? field.name;
		Object.defineProperty(shape, field.name, {
			value: field.required
				? requiredFieldTypeToZod(field.type, label)
				: fieldTypeToZod(field.type, label),
			enumerable: true,
			writable: true,
			configurable: true,
		});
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

/** Whether the trigger can receive a response via a Respond to Webhook node. */
export function shouldCaptureCallableTriggerResponse(trigger: DetectedCallableTrigger): boolean {
	return (
		trigger.triggerType === 'webhook' ||
		(trigger.triggerType === 'chatTrigger' &&
			getChatTriggerResponseMode(trigger.node) === 'responseNode')
	);
}

/** Whether a `sendResponse` payload came from a real response node rather than an empty sentinel. */
export function isCapturedHttpResponse(response: unknown): response is IExecuteResponsePromiseData {
	return (
		isRecord(response) && ('body' in response || 'statusCode' in response || 'headers' in response)
	);
}

function normaliseCapturedResponseOutput(response: IExecuteResponsePromiseData): unknown[] {
	const body: unknown = 'body' in response ? response.body : response;
	if (body === undefined) return [];
	if (Array.isArray(body)) return body;
	if (Buffer.isBuffer(body)) {
		const headers = 'headers' in response && isRecord(response.headers) ? response.headers : null;
		const contentType =
			headers && typeof headers['content-type'] === 'string' ? headers['content-type'] : undefined;
		return [
			contentType?.startsWith('text/')
				? body.toString('utf8')
				: { data: body.toString('base64'), ...(contentType ? { mimeType: contentType } : {}) },
		];
	}
	return [body];
}

/**
 * Resolves the tool output for a completed run. Prefers any response captured from
 * Respond to Webhook, then applies Webhook `responseData` settings before falling back to
 * the last executed node's items.
 */
export function resolveCallableTriggerOutput(
	trigger: DetectedCallableTrigger,
	lastNodeItems: unknown[],
	capturedResponse?: IExecuteResponsePromiseData,
): unknown[] {
	if (capturedResponse !== undefined) {
		return normaliseCapturedResponseOutput(capturedResponse);
	}

	if (trigger.triggerType !== 'webhook') return lastNodeItems;

	const params = trigger.node.parameters ?? {};
	const rawOptions: unknown = params.options;
	const options = isRecord(rawOptions) ? rawOptions : undefined;
	const responseMode = typeof params.responseMode === 'string' ? params.responseMode : 'onReceived';
	// The editor does not save a default value, and the Webhook node defaults to the first item.
	const responseData =
		typeof params.responseData === 'string' && params.responseData.length > 0
			? params.responseData
			: options?.noResponseBody === true
				? 'noData'
				: responseMode === 'lastNode'
					? 'firstEntryJson'
					: undefined;

	if (responseData === 'noData') return [];

	if (
		responseMode === 'onReceived' &&
		typeof options?.responseData === 'string' &&
		options.responseData.length > 0 &&
		!options.responseData.trim().startsWith('=')
	) {
		return [options.responseData];
	}

	if (responseData === 'firstEntryJson') {
		if (lastNodeItems.length === 0) return [];
		let first: unknown = lastNodeItems[0];
		const propertyName = options?.responsePropertyName;
		if (
			typeof propertyName === 'string' &&
			propertyName.length > 0 &&
			!propertyName.trim().startsWith('=')
		) {
			first = get(first, propertyName);
		}
		if (first === undefined) return [];
		return Array.isArray(first) ? first : [first];
	}

	return lastNodeItems;
}

/** Builds the trigger pin data matching what each trigger emits in a normal run. */
export async function buildCallableTriggerPinData(
	trigger: DetectedCallableTrigger,
	parsedInput: IDataObject,
	workflow: Pick<WorkflowEntity, 'settings'>,
	defaultTimezone?: string,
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
							body: parsedInput.body === undefined ? {} : parsedInput.body,
						},
					},
				],
			};

		case 'formTrigger': {
			const hiddenDefaults = getFormHiddenFieldDefaults(trigger.node);
			const keyToRawIdentifier = new Map(
				resolveFormTriggerFields(trigger.node).map((field) => [
					field.schemaKey,
					field.rawIdentifier,
				]),
			);
			const submittedFields: IDataObject = {};
			for (const [key, value] of Object.entries(parsedInput)) {
				if (value !== undefined) {
					const targetKey = keyToRawIdentifier.get(key) ?? key;
					Object.defineProperty(submittedFields, targetKey, {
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
				typeof configuredTz === 'string' &&
				configuredTz.length > 0 &&
				configuredTz !== 'DEFAULT' &&
				moment.tz.zone(configuredTz)
					? configuredTz
					: undefined;
			const instanceTimezone =
				typeof defaultTimezone === 'string' &&
				defaultTimezone.length > 0 &&
				moment.tz.zone(defaultTimezone)
					? defaultTimezone
					: undefined;
			const timezone =
				workflowTimezone ??
				instanceTimezone ??
				Intl.DateTimeFormat().resolvedOptions().timeZone ??
				'UTC';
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
