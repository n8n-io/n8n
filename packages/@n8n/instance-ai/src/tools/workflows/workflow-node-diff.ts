/**
 * Node-level diff between a built workflow and its previously saved version.
 *
 * `workflow_builder_build_workflow` round-trips the whole workflow (get-as-code → edit → build),
 * so every build re-submits nodes the user never asked to touch. These helpers
 * let the build pipeline tell touched nodes apart from pre-existing ones, so
 * validation and setup routing never punish a node for merely being present.
 *
 * Nodes are paired by id, which get-as-code preserves across the edit round-trip,
 * with a name fallback for nodes without a saved id counterpart. A previously
 * disconnected node pulled into the flow counts as changed, even when its
 * parameters are byte-identical: it never ran before. Re-wiring a node that was
 * already connected (a step added before or after it) does not.
 */

import { isRecord } from '@n8n/utils/is-record';
import {
	containsExpression,
	isSensitiveHeader,
	isCredentialFieldName,
	type WorkflowJSON,
} from '@n8n/workflow-sdk';
import { NODE_EXECUTION_SETTING_PROPERTIES, NODE_SETTING_PROPERTIES } from 'n8n-workflow';
import { isDeepStrictEqual } from 'node:util';

import { CHAT_MODEL_ID_PARAMETER_KEYS, extractChatModelParameter } from './chat-model-validation';
import type { ValidationWarning } from './workflow-validation-warnings';

type NodeJSON = WorkflowJSON['nodes'][number];

/**
 * Pair a built node with its saved counterpart: by id first, then by name. When saved nodes share
 * an id, the one with the name of the built node is the counterpart. If none has that name, the
 * first one is. The SDK code generator keeps a duplicated id on the first node in graph order.
 */
export function counterpartFinder(
	savedWorkflow: WorkflowJSON,
): (node: NodeJSON) => NodeJSON | undefined {
	const byId = new Map<string, NodeJSON[]>();
	const byName = new Map<string, NodeJSON>();
	for (const node of savedWorkflow.nodes ?? []) {
		// Stryker disable next-line ConditionalExpression: the lookup does not read the entry of a node with no id
		if (node.id) byId.set(node.id, [...(byId.get(node.id) ?? []), node]);
		if (node.name) byName.set(node.name, node);
	}
	return (node) => {
		const sameId = node.id ? byId.get(node.id) : undefined;
		return (
			sameId?.find((saved) => saved.name === node.name) ??
			sameId?.[0] ??
			(node.name ? byName.get(node.name) : undefined)
		);
	};
}

/** The node's identity key inside a signature: id when present, else name. */
function nodeKey(node: NodeJSON): string {
	if (node.id) return node.id;
	return node.name ?? '';
}

/**
 * Sorted edge lists per node, in id-space so a neighbour's rename does not
 * shift this node's signature. Nodes referenced in connections but absent
 * from the node list keep their name as the key.
 */
function connectionSignatures(workflow: WorkflowJSON): Map<string, string[]> {
	const keyByName = new Map<string, string>();
	for (const node of workflow.nodes ?? []) {
		if (node.name) keyByName.set(node.name, nodeKey(node));
	}

	const edgesByKey = new Map<string, string[]>();
	const add = (key: string, edge: string) => {
		const list = edgesByKey.get(key) ?? [];
		list.push(edge);
		edgesByKey.set(key, list);
	};

	for (const [sourceName, byType] of Object.entries(workflow.connections ?? {})) {
		if (!isRecord(byType)) continue;
		const sourceKey = keyByName.get(sourceName) ?? sourceName;
		for (const [connectionType, outputs] of Object.entries(byType)) {
			if (!Array.isArray(outputs)) continue;
			outputs.forEach((targets, outputIndex) => {
				if (!Array.isArray(targets)) return;
				for (const target of targets) {
					if (!isRecord(target) || typeof target.node !== 'string') continue;
					const targetKey = keyByName.get(target.node) ?? target.node;
					const inputIndex = typeof target.index === 'number' ? target.index : 0;
					const edge = `${connectionType}[${outputIndex}] ${sourceKey} > ${targetKey}[${inputIndex}]`;
					add(sourceKey, `out ${edge}`);
					add(targetKey, `in ${edge}`);
				}
			});
		}
	}

	for (const list of edgesByKey.values()) list.sort();
	return edgesByKey;
}

type SignatureLookup = Map<string, string[]>;

function connectionsUnchanged(
	node: NodeJSON,
	saved: NodeJSON,
	builtSignatures: SignatureLookup,
	savedSignatures: SignatureLookup,
): boolean {
	return isDeepStrictEqual(
		builtSignatures.get(nodeKey(node)) ?? [],
		savedSignatures.get(nodeKey(saved)) ?? [],
	);
}

function wiredIntoFlow(
	node: NodeJSON,
	saved: NodeJSON,
	builtSignatures: SignatureLookup,
	savedSignatures: SignatureLookup,
): boolean {
	return (
		(savedSignatures.get(nodeKey(saved)) ?? []).length === 0 &&
		(builtSignatures.get(nodeKey(node)) ?? []).length > 0
	);
}

function parametersUnchanged(node: NodeJSON, saved: NodeJSON): boolean {
	return (
		node.type === saved.type &&
		(node.typeVersion ?? 1) === (saved.typeVersion ?? 1) &&
		isDeepStrictEqual(node.parameters ?? {}, saved.parameters ?? {})
	);
}

function nodeUnchanged(node: NodeJSON, saved: NodeJSON): boolean {
	return (
		parametersUnchanged(node, saved) &&
		node.name === saved.name &&
		isDeepStrictEqual(node.credentials ?? {}, saved.credentials ?? {}) &&
		(node.disabled ?? false) === (saved.disabled ?? false)
	);
}

type WorkflowSettingProperty = (typeof NODE_SETTING_PROPERTIES)[number];
type ComparedWorkflowSetting = Exclude<WorkflowSettingProperty, 'continueOnFail'>;
export type NodeSettingField = ComparedWorkflowSetting | 'extendsCredential';
type NodeSettingValue = NodeJSON[NodeSettingField];

// The read maps `continueOnFail` to `onError`, so neither node carries it here.
const isComparedWorkflowSetting = (
	field: WorkflowSettingProperty,
): field is ComparedWorkflowSetting => field !== 'continueOnFail';

/** A workflow diff list, plus `extendsCredential`, which that diff does not compare. */
const toBuilderFields = (properties: readonly WorkflowSettingProperty[]): NodeSettingField[] => [
	...properties.filter(isComparedWorkflowSetting),
	'extendsCredential',
];

/** All settings, for the report of settings that a build changes. */
const NODE_SETTING_FIELDS = toBuilderFields(NODE_SETTING_PROPERTIES);

/** Only the settings that change how a node runs, for the credential-warning downgrade. */
const EXECUTION_SETTING_FIELDS = toBuilderFields(NODE_EXECUTION_SETTING_PROPERTIES);

export interface NodeSettingChange {
	field: NodeSettingField;
	saved: NodeSettingValue;
	built: NodeSettingValue;
}

export interface ChangedNodeSettings {
	nodeName: string;
	settings: NodeSettingChange[];
}

/** Codegen writes boolean settings only when true, so `false` and absent compare equal. */
const normalizeSetting = (value: NodeSettingValue) => (value === false ? undefined : value);

function settingChanges(
	node: NodeJSON,
	saved: NodeJSON,
	fields: readonly NodeSettingField[] = NODE_SETTING_FIELDS,
): NodeSettingChange[] {
	return fields
		.filter((field) => normalizeSetting(node[field]) !== normalizeSetting(saved[field]))
		.map((field) => ({ field, saved: saved[field], built: node[field] }));
}

function executionSettingsUnchanged(node: NodeJSON, saved: NodeJSON): boolean {
	return settingChanges(node, saved, EXECUTION_SETTING_FIELDS).length === 0;
}

/**
 * Nodes whose persisted settings (error handling, retries, execute once, notes,
 * webhookId, …) differ from the saved node with the same ID. These settings change how
 * a node runs but not its parameters, so `computeChangedNodeNames` does not see them.
 */
export function findChangedNodeSettings(
	workflow: WorkflowJSON,
	savedWorkflow: WorkflowJSON,
): ChangedNodeSettings[] {
	const savedById = new Map((savedWorkflow.nodes ?? []).map((node) => [node.id, node]));
	return (workflow.nodes ?? []).flatMap((node) => {
		const saved = node.id ? savedById.get(node.id) : undefined;
		const settings = saved ? settingChanges(node, saved) : [];
		return settings.length > 0 ? [{ nodeName: node.name ?? node.id, settings }] : [];
	});
}

const describeSettingValue = (value: NodeSettingValue) =>
	value === undefined ? 'not set' : JSON.stringify(value);

function describeNodeSettings({ nodeName, settings }: ChangedNodeSettings): string {
	const changes = settings.map(
		({ field, saved, built }) =>
			`${field}: ${describeSettingValue(saved)} -> ${describeSettingValue(built)}`,
	);
	return `"${nodeName}" (${changes.join(', ')})`;
}

/** Informational: a setting change can be intended, so it never blocks the save. */
export function nodeSettingsChangedWarning(
	changes: ChangedNodeSettings[],
): ValidationWarning | undefined {
	if (changes.length === 0) return undefined;
	return {
		code: 'node_settings_changed',
		message:
			`This build changed saved node settings: ${changes.map(describeNodeSettings).join('; ')}. ` +
			'These settings change how a node runs. If you did not mean to change them, ' +
			'restore the saved values in the source file and build again.',
		severity: 'informational',
	};
}

/**
 * Names of nodes this build added or modified relative to the saved workflow
 * (type, typeVersion, parameters, credentials, disabled state, or name differ,
 * or a disconnected node got wired into the flow). Unnamed nodes are always
 * treated as changed.
 */
export function computeChangedNodeNames(
	workflow: WorkflowJSON,
	savedWorkflow: WorkflowJSON,
): string[] {
	const findCounterpart = counterpartFinder(savedWorkflow);
	const builtSignatures = connectionSignatures(workflow);
	const savedSignatures = connectionSignatures(savedWorkflow);
	const changed: string[] = [];
	for (const node of workflow.nodes ?? []) {
		if (!node.name) continue;
		const saved = findCounterpart(node);
		if (
			!saved ||
			!nodeUnchanged(node, saved) ||
			wiredIntoFlow(node, saved, builtSignatures, savedSignatures)
		) {
			changed.push(node.name);
		}
	}
	return changed;
}

function httpAuthentication(node: NodeJSON, parameterPath: string): unknown[] | undefined {
	const params = node.parameters ?? {};
	const options = isRecord(params.options) ? params.options : {};
	const header = parameterPath.startsWith('headerParameters.parameters[');
	const group = header ? 'headerParameters' : 'queryParameters';
	const prefix = `${group}.parameters[`;
	if (!parameterPath.startsWith(prefix) || !parameterPath.endsWith(']')) return undefined;
	const name = parameterPath.slice(prefix.length, -1);
	if (!(header ? isSensitiveHeader(name) : isCredentialFieldName(name))) return undefined;
	const collection = params[group];
	if (!isRecord(collection) || !Array.isArray(collection.parameters)) return undefined;
	const values: unknown[] = [];
	for (const entry of collection.parameters) {
		if (!isRecord(entry) || typeof entry.name !== 'string') continue;
		if (header ? entry.name.toLowerCase() === name.toLowerCase() : entry.name === name) {
			values.push(entry.value);
		}
	}
	if (values.length === 0) return undefined;
	return [
		...['url', 'requestUrl', 'authentication', 'genericAuthType', 'nodeCredentialType'].map(
			(key) => params[key],
		),
		values,
		params[header ? 'sendHeaders' : 'sendQuery'],
		params[header ? 'specifyHeaders' : 'specifyQuery'],
		params[header ? 'jsonHeaders' : 'jsonQuery'],
		...[
			'redirect',
			'sendCredentialsOnCrossOriginRedirect',
			'proxy',
			'pagination',
			'allowUnauthorizedCerts',
			'lowercaseHeaders',
		].map((key) => options[key]),
		node.credentials ?? {},
	];
}

/** Credential and agent prompt findings that block only when the build changed the node. */
const UNCHANGED_NODE_CODES = new Set([
	'PREFER_PREDEFINED_CREDENTIAL',
	'SET_CREDENTIAL_FIELD',
	'PLAIN_GENERIC_AUTH',
	'AGENT_NO_SYSTEM_MESSAGE',
	'AGENT_STATIC_PROMPT',
]);

function valueAtPath(parameters: Record<string, unknown>, path: string): unknown {
	let current: unknown = parameters;
	for (const segment of path.split('.')) {
		if (!isRecord(current)) return undefined;
		current = current[segment];
	}
	return current;
}

/**
 * A chat-model finding follows the model and the flagged parameter. A finding
 * on the model id comes from the live lookup with the connected credential, so
 * it also follows the credentials.
 */
function chatModelInputsUnchanged(
	parameterPath: string | undefined,
	node: NodeJSON,
	saved: NodeJSON,
): boolean {
	if (!parameterPath) return false;
	const parameters = node.parameters ?? {};
	const savedParameters = saved.parameters ?? {};
	// Compare the model id, not its stored form: a plain string and a resource
	// locator with the same id select the same model.
	const isModelPath = CHAT_MODEL_ID_PARAMETER_KEYS.some((key) => key === parameterPath);
	return (
		(isModelPath
			? isDeepStrictEqual(node.credentials ?? {}, saved.credentials ?? {})
			: isDeepStrictEqual(
					valueAtPath(parameters, parameterPath),
					valueAtPath(savedParameters, parameterPath),
				)) &&
		extractChatModelParameter(parameters)?.modelId ===
			extractChatModelParameter(savedParameters)?.modelId &&
		(node.disabled ?? false) === (saved.disabled ?? false)
	);
}

/** Compare the cause of auth and missing-output findings, not unrelated node edits. */
export function downgradeUnchangedNodeBlockers(
	warnings: ValidationWarning[],
	workflow: WorkflowJSON,
	savedWorkflow: WorkflowJSON | undefined,
): ValidationWarning[] {
	if (!savedWorkflow) return warnings;

	const findCounterpart = counterpartFinder(savedWorkflow);
	const builtSignatures = connectionSignatures(workflow);
	const savedSignatures = connectionSignatures(savedWorkflow);
	const nodesByName = new Map((workflow.nodes ?? []).map((node) => [node.name, node]));

	return warnings.map((warning) => {
		if (warning.severity === 'informational') return warning;
		if (!warning.nodeName) return warning;
		const node = nodesByName.get(warning.nodeName);
		const saved = node && findCounterpart(node);
		if (
			!node ||
			!saved ||
			(node.id && saved.id && node.id !== saved.id) ||
			node.type !== saved.type ||
			(node.typeVersion ?? 1) !== (saved.typeVersion ?? 1)
		)
			return warning;

		if (warning.code === 'HARDCODED_CREDENTIALS') {
			const url = node.parameters?.url ?? node.parameters?.requestUrl;
			const before = warning.parameterPath && httpAuthentication(saved, warning.parameterPath);
			const after = warning.parameterPath && httpAuthentication(node, warning.parameterPath);
			// ponytail: expression URLs stay blocking; comparing them needs execution data.
			if (
				node.type !== 'n8n-nodes-base.httpRequest' ||
				(node.disabled ?? false) !== (saved.disabled ?? false) ||
				typeof url !== 'string' ||
				containsExpression(url) ||
				!before ||
				!after ||
				!isDeepStrictEqual(before, after)
			)
				return warning;
		} else if (warning.code === 'SWITCH_NO_OUTPUT_CONNECTIONS') {
			if (
				node.type !== 'n8n-nodes-base.switch' ||
				saved.disabled === true ||
				node.disabled === true ||
				(savedSignatures.get(nodeKey(saved)) ?? []).some((edge) => edge.startsWith('out main[')) ||
				(builtSignatures.get(nodeKey(node)) ?? []).some((edge) => edge.startsWith('out main['))
			)
				return warning;
		} else if (warning.code === 'INVALID_PARAMETER') {
			if (
				!parametersUnchanged(node, saved) ||
				!connectionsUnchanged(node, saved, builtSignatures, savedSignatures)
			)
				return warning;
		} else if (warning.code === 'chat_model_validation') {
			if (
				!chatModelInputsUnchanged(warning.parameterPath, node, saved) ||
				// A new consumer, such as another agent, would also run the model.
				!connectionsUnchanged(node, saved, builtSignatures, savedSignatures)
			)
				return warning;
		} else if (UNCHANGED_NODE_CODES.has(warning.code)) {
			if (
				!nodeUnchanged(node, saved) ||
				!executionSettingsUnchanged(node, saved) ||
				wiredIntoFlow(node, saved, builtSignatures, savedSignatures)
			)
				return warning;
		} else {
			return warning;
		}

		return {
			...warning,
			severity: 'informational' as const,
			message: `${warning.message} (pre-existing node issue; not blocking this edit)`,
		};
	});
}
