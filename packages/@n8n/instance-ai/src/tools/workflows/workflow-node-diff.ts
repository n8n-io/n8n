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

/** Pair a built node with its saved counterpart: by id first, then by name. */
function counterpartFinder(savedWorkflow: WorkflowJSON): (node: NodeJSON) => NodeJSON | undefined {
	const byId = new Map<string, NodeJSON>();
	const byName = new Map<string, NodeJSON>();
	for (const node of savedWorkflow.nodes ?? []) {
		if (node.id) byId.set(node.id, node);
		if (node.name) byName.set(node.name, node);
	}
	return (node) =>
		(node.id ? byId.get(node.id) : undefined) ?? (node.name ? byName.get(node.name) : undefined);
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
 * Credentials count as unchanged when the builder kept the saved ones, even if
 * credential resolution then attached others on its own.
 */
function builderCredentialsUnchanged(
	node: NodeJSON,
	saved: NodeJSON,
	authored: NodeJSON | undefined,
): boolean {
	const savedCredentials = saved.credentials ?? {};
	return (
		isDeepStrictEqual(node.credentials ?? {}, savedCredentials) ||
		(authored !== undefined && isDeepStrictEqual(authored.credentials ?? {}, savedCredentials))
	);
}

/** A chat-model finding follows the model, the flagged parameter, and the credentials only. */
function chatModelInputsUnchanged(
	parameterPath: string | undefined,
	node: NodeJSON,
	saved: NodeJSON,
	authored: NodeJSON | undefined,
): boolean {
	if (!parameterPath) return false;
	const parameters = node.parameters ?? {};
	const savedParameters = saved.parameters ?? {};
	// Compare the model id, not its stored form: a plain string and a resource
	// locator with the same id select the same model.
	const isModelPath = CHAT_MODEL_ID_PARAMETER_KEYS.some((key) => key === parameterPath);
	return (
		(isModelPath ||
			isDeepStrictEqual(
				valueAtPath(parameters, parameterPath),
				valueAtPath(savedParameters, parameterPath),
			)) &&
		extractChatModelParameter(parameters)?.modelId ===
			extractChatModelParameter(savedParameters)?.modelId &&
		builderCredentialsUnchanged(node, saved, authored) &&
		(node.disabled ?? false) === (saved.disabled ?? false)
	);
}

/**
 * Compare the cause of auth and missing-output findings, not unrelated node edits.
 * `authoredWorkflow` is the workflow as the builder wrote it, before credential
 * resolution changed it.
 */
export function downgradeUnchangedNodeBlockers(
	warnings: ValidationWarning[],
	workflow: WorkflowJSON,
	savedWorkflow: WorkflowJSON | undefined,
	authoredWorkflow?: WorkflowJSON,
): ValidationWarning[] {
	if (!savedWorkflow) return warnings;

	const findCounterpart = counterpartFinder(savedWorkflow);
	const builtSignatures = connectionSignatures(workflow);
	const savedSignatures = connectionSignatures(savedWorkflow);
	const nodesByName = new Map((workflow.nodes ?? []).map((node) => [node.name, node]));
	const authoredByName = new Map((authoredWorkflow?.nodes ?? []).map((node) => [node.name, node]));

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
				!chatModelInputsUnchanged(
					warning.parameterPath,
					node,
					saved,
					authoredByName.get(warning.nodeName),
				) ||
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

/** A chat-model finding on the model id. Only the live credential lookup reports these as errors. */
function isModelReachFinding(finding: ValidationWarning): boolean {
	return (
		finding.code === 'chat_model_validation' &&
		CHAT_MODEL_ID_PARAMETER_KEYS.some((key) => key === finding.parameterPath)
	);
}

/**
 * Names of the nodes where a downgrade made a model-reach finding
 * informational. `findings` and `downgraded` are the input and the output of
 * `downgradeUnchangedNodeBlockers`.
 */
function downgradedModelReachNodeNames(
	findings: ValidationWarning[],
	downgraded: ValidationWarning[],
): Set<string> {
	const names = new Set<string>();
	findings.forEach((finding, index) => {
		const result = downgraded[index];
		if (finding.severity === 'informational' || result?.severity !== 'informational') return;
		if (!isModelReachFinding(finding)) return;
		if (result.nodeName) names.add(result.nodeName);
	});
	return names;
}

/**
 * Give back the builder's credentials to nodes whose model-reach finding a
 * downgrade made informational, when credential resolution changed their
 * credentials on its own. The finding is about those new credentials, so the
 * save must not keep them. Other findings, such as a rejected temperature, do
 * not depend on the credential, so the attached credentials stay. The node then stays as the user saved it. Parameters that resolution
 * changed with the credentials go back too. Other parameter changes stay, for
 * example setup values that save preparation restored.
 * `resolvedWorkflow` is the workflow right after credential resolution. It is
 * `workflow` when nothing changed the workflow since then.
 * Returns the names of the nodes that changed.
 */
export function restoreAutoAttachedCredentials(input: {
	workflow: WorkflowJSON;
	authoredWorkflow: WorkflowJSON;
	resolvedWorkflow?: WorkflowJSON;
	savedWorkflow: WorkflowJSON | undefined;
	findings: ValidationWarning[];
	downgraded: ValidationWarning[];
}): string[] {
	if (!input.savedWorkflow) return [];
	const findCounterpart = counterpartFinder(input.savedWorkflow);
	const authoredByName = nodesByName(input.authoredWorkflow);
	const resolvedByName = nodesByName(input.resolvedWorkflow ?? input.workflow);
	const downgradedNames = downgradedModelReachNodeNames(input.findings, input.downgraded);
	const restored: string[] = [];
	for (const node of input.workflow.nodes) {
		if (!node.name || !downgradedNames.has(node.name)) continue;
		const authored = authoredByName.get(node.name);
		const resolved = resolvedByName.get(node.name);
		const saved = findCounterpart(node);
		if (!authored || !resolved || !saved || !isAutoAttached(resolved, authored, saved)) continue;
		node.credentials = structuredClone(authored.credentials);
		if (node.credentials === undefined) delete node.credentials;
		node.parameters = undoResolutionParameters(node, authored, resolved);
		restored.push(node.name);
	}
	return restored;
}

function nodesByName(workflow: WorkflowJSON): Map<string | undefined, NodeJSON> {
	return new Map(workflow.nodes.map((node) => [node.name, node]));
}

/** The node parameters, with each key that credential resolution changed set back to the builder's value. */
function undoResolutionParameters(
	node: NodeJSON,
	authored: NodeJSON,
	resolved: NodeJSON,
): NodeJSON['parameters'] {
	const authoredParameters = authored.parameters ?? {};
	const resolvedParameters = resolved.parameters ?? {};
	const parameters = { ...node.parameters };
	const keys = new Set([...Object.keys(authoredParameters), ...Object.keys(resolvedParameters)]);
	for (const key of keys) {
		if (isDeepStrictEqual(authoredParameters[key], resolvedParameters[key])) continue;
		if (authoredParameters[key] === undefined) delete parameters[key];
		else parameters[key] = structuredClone(authoredParameters[key]);
	}
	return parameters;
}

/** The builder kept the saved credentials, and credential resolution replaced them. */
function isAutoAttached(node: NodeJSON, authored: NodeJSON, saved: NodeJSON): boolean {
	const savedCredentials = saved.credentials ?? {};
	return (
		isDeepStrictEqual(authored.credentials ?? {}, savedCredentials) &&
		!isDeepStrictEqual(node.credentials ?? {}, savedCredentials)
	);
}
