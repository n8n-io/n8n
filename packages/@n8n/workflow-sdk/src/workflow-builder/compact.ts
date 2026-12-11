/**
 * Compact LLM-native authoring primitives for @n8n/workflow-sdk.
 *
 * Compiles concise workflow declarations into the exact same WorkflowBuilder
 * nodes and canonical n8n WorkflowJSON shapes as the verbose builder API.
 */

import { isRecord } from '@n8n/utils/is-record';

import { node, trigger, newCredential, placeholder } from './node-builders/node-builder';
import { nodeJson } from '../expression';
import type {
	CredentialReference,
	IDataObject,
	NewCredentialValue,
	NodeConfig,
	NodeInstance,
	SubnodeConfig,
	TriggerInstance,
} from '../types/base';
import { isTriggerNodeType } from '../utils/trigger-detection';

const SUBNODE_KEYS = [
	'model',
	'memory',
	'tools',
	'outputParser',
	'embedding',
	'embeddings',
	'vectorStore',
	'retriever',
	'documentLoader',
	'textSplitter',
	'reranker',
] as const;

export type CompactCredentialValue =
	| string
	| [name: string, id: string]
	| CredentialReference
	| NewCredentialValue;

type CompactSubnodeInput = NodeInstance<string, string, unknown>;

export type CompactNodeOptions = NodeConfig & {
	/** Concise credential map: `{ slackApi: 'Slack Bot' }` or `{ slackApi: ['Slack Bot', 'id'] }`. */
	creds?: Record<string, CompactCredentialValue>;
	model?: CompactSubnodeInput | CompactSubnodeInput[] | CompactSubnodeInput[][];
	memory?: CompactSubnodeInput;
	tools?: CompactSubnodeInput[];
	outputParser?: CompactSubnodeInput;
	embedding?: CompactSubnodeInput | CompactSubnodeInput[];
	embeddings?: CompactSubnodeInput | CompactSubnodeInput[];
	vectorStore?: CompactSubnodeInput;
	retriever?: CompactSubnodeInput;
	documentLoader?: CompactSubnodeInput | CompactSubnodeInput[];
	textSplitter?: CompactSubnodeInput;
	reranker?: CompactSubnodeInput | CompactSubnodeInput[];
};

const BASE_PREFIX = 'n8n-nodes-base.';
const AI_PREFIX = '@n8n/n8n-nodes-langchain.';

const VALID_ASSIGNMENT_TYPES = new Set([
	'string',
	'number',
	'boolean',
	'array',
	'object',
	'binary',
]);

export type CompactAssignmentType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'binary';

export type CompactFieldEntry =
	| string
	| number
	| boolean
	| null
	| IDataObject
	| [unknown, CompactAssignmentType]
	| [unknown, CompactAssignmentType, string];

export type CompactConditionTuple = [left: unknown, op: string, right?: unknown];

export interface WhenOptions {
	caseSensitive?: boolean;
	loose?: boolean;
	version?: number;
	/** Extra top-level `options` parameter object on the IF/Filter node. */
	options?: IDataObject;
}

export type CompactSwitchRule =
	| [outputKey: string | null, left: unknown, op: string, right?: unknown]
	| [
			outputKey: string | null,
			conditions: CompactConditionTuple[],
			combinator?: 'and' | 'or',
			opts?: Omit<WhenOptions, 'options'>,
	  ];

export interface CasesOptions {
	fallback?: boolean | string;
	caseSensitive?: boolean;
	loose?: boolean;
	version?: number;
	options?: IDataObject;
}

const OP_ALIASES: Record<string, string> = {
	eq: 'equals',
	'==': 'equals',
	'===': 'equals',
	neq: 'notEquals',
	'!=': 'notEquals',
	'!==': 'notEquals',
	'>': 'gt',
	'>=': 'gte',
	'<': 'lt',
	'<=': 'lte',
};

const REVERSE_OP_ALIASES: Record<string, string> = {
	equals: 'eq',
	notEquals: 'neq',
	gt: '>',
	gte: '>=',
	lt: '<',
	lte: '<=',
};

const NUMERIC_OPS = new Set(['gt', 'gte', 'lt', 'lte']);
const BOOLEAN_OPS = new Set(['true', 'false']);
const UNARY_OPS = new Set(['exists', 'notExists', 'empty', 'notEmpty', 'true', 'false']);

const SIMPLE_DISCRIMINATOR_RE = /^[A-Za-z0-9_-]+$/;
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const CODE_MODES = new Set(['runOnceForAllItems', 'runOnceForEachItem']);

const LANGCHAIN_EXACT_NAMES = new Set([
	'agent',
	'anthropic',
	'chainLlm',
	'chainRetrievalQa',
	'chainSummarization',
	'chatTrigger',
	'googleGemini',
	'informationExtractor',
	'mcpClientTool',
	'mcpTrigger',
	'openAi',
	'sentimentAnalysis',
	'textClassifier',
]);

const LANGCHAIN_NAME_PREFIXES = [
	'document',
	'embeddings',
	'lmChat',
	'lmOpenAi',
	'memory',
	'outputParser',
	'reranker',
	'retriever',
	'textSplitter',
	'tool',
	'vectorStore',
];

function isLangchainShortName(name: string): boolean {
	if (LANGCHAIN_EXACT_NAMES.has(name)) return true;
	return LANGCHAIN_NAME_PREFIXES.some(
		(prefix) =>
			name.length > prefix.length && name.startsWith(prefix) && /[A-Z]/.test(name[prefix.length]),
	);
}

function isHttpMethodNode(type: string): boolean {
	return type === 'n8n-nodes-base.httpRequest' || type === 'n8n-nodes-base.httpRequestTool';
}

function isWebhookMethodNode(type: string): boolean {
	return type === 'n8n-nodes-base.webhook';
}

/**
 * Resolve a compact node spec like `'httpRequest@4.3'`, `'httpRequest@4.3/POST'`,
 * `'webhook@2.1/POST'`, `'emailSend@2.2/send'`, `'ai:agent@3.1'`, or
 * `'slack@2.3/message:post'` into its full n8n node type, numeric version,
 * and optional shorthand parameters.
 */
export function resolveNodeSpec(spec: string): {
	type: string;
	version: number;
	defaultParams?: IDataObject;
} {
	if (typeof spec !== 'string' || spec.trim() === '') {
		throw new TypeError("n() requires a non-empty node spec string like 'httpRequest@4.3'.");
	}
	let coreSpec = spec;
	let resource: string | undefined;
	let operation: string | undefined;
	let singleSuffix: string | undefined;

	const actionMatch = /^(.+@\d+(?:\.\d+)?)\/([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/.exec(spec);
	if (actionMatch) {
		coreSpec = actionMatch[1];
		resource = actionMatch[2];
		operation = actionMatch[3];
	} else {
		const singleMatch = /^(.+@\d+(?:\.\d+)?)\/([A-Za-z0-9_-]+)$/.exec(spec);
		if (singleMatch) {
			coreSpec = singleMatch[1];
			singleSuffix = singleMatch[2];
		}
	}

	const versionMatch = /^(.+)@(\d+(?:\.\d+)?)$/.exec(coreSpec);
	const rawType = versionMatch ? versionMatch[1] : coreSpec;
	const version = versionMatch ? Number(versionMatch[2]) : 1;

	let type: string;
	if (rawType.startsWith('ai:')) {
		type = `${AI_PREFIX}${rawType.slice(3)}`;
	} else if (!rawType.includes('.')) {
		type = isLangchainShortName(rawType) ? `${AI_PREFIX}${rawType}` : `${BASE_PREFIX}${rawType}`;
	} else {
		type = rawType;
	}

	let defaultParams: IDataObject | undefined;
	if (resource !== undefined && operation !== undefined) {
		defaultParams = { resource, operation };
	} else if (singleSuffix !== undefined) {
		if (isHttpMethodNode(type) && HTTP_METHODS.has(singleSuffix)) {
			defaultParams = { method: singleSuffix };
		} else if (isWebhookMethodNode(type) && HTTP_METHODS.has(singleSuffix)) {
			defaultParams = { httpMethod: singleSuffix };
		} else if (type === 'n8n-nodes-base.code' && CODE_MODES.has(singleSuffix)) {
			defaultParams = { mode: singleSuffix };
		} else {
			defaultParams = { operation: singleSuffix };
		}
	}

	return {
		type,
		version,
		...(defaultParams ? { defaultParams } : {}),
	};
}

/**
 * Format a full n8n node type, version, and optional parameters into the shortest spec,
 * returning the parameter keys consumed into the spec suffix.
 */
export function formatNodeSpec(
	type: string,
	version: number | string | undefined,
	params?: Record<string, unknown>,
): { spec: string; consumedKeys: readonly string[] } {
	const v = version ?? 1;
	let base: string;
	if (type.startsWith(BASE_PREFIX)) {
		base = `${type.slice(BASE_PREFIX.length)}@${v}`;
	} else if (type.startsWith(AI_PREFIX)) {
		base = `ai:${type.slice(AI_PREFIX.length)}@${v}`;
	} else {
		base = `${type}@${v}`;
	}

	if (params) {
		const resource = params.resource;
		const operation = params.operation;
		if (
			typeof resource === 'string' &&
			typeof operation === 'string' &&
			SIMPLE_DISCRIMINATOR_RE.test(resource) &&
			SIMPLE_DISCRIMINATOR_RE.test(operation)
		) {
			return { spec: `${base}/${resource}:${operation}`, consumedKeys: ['resource', 'operation'] };
		}

		if (
			isHttpMethodNode(type) &&
			typeof params.method === 'string' &&
			HTTP_METHODS.has(params.method)
		) {
			return { spec: `${base}/${params.method}`, consumedKeys: ['method'] };
		}

		if (
			isWebhookMethodNode(type) &&
			typeof params.httpMethod === 'string' &&
			HTTP_METHODS.has(params.httpMethod)
		) {
			return { spec: `${base}/${params.httpMethod}`, consumedKeys: ['httpMethod'] };
		}
	}

	return { spec: base, consumedKeys: [] };
}

function normalizeCompactOptions(opts: CompactNodeOptions | undefined): NodeConfig {
	if (!opts) return {};
	const { creds, ...rest } = opts;
	const config: NodeConfig = { ...rest };

	// Expand concise `creds: { key: 'Name' | ['Name', 'id'] }` into `credentials`
	if (creds) {
		const expanded: Record<string, CredentialReference | NewCredentialValue | string> = {
			...(config.credentials as
				| Record<string, CredentialReference | NewCredentialValue | string>
				| undefined),
		};
		for (const [key, val] of Object.entries(creds)) {
			if (typeof val === 'string') {
				expanded[key] = newCredential(val);
			} else if (Array.isArray(val)) {
				expanded[key] = newCredential(val[0], typeof val[1] === 'string' ? val[1] : undefined);
			} else {
				expanded[key] = val;
			}
		}
		config.credentials = expanded;
	}

	// Fold direct subnode keys (`model`, `tools`, `memory`, `outputParser`, etc.) into `config.subnodes`
	let liftedSubnodes: SubnodeConfig | undefined;
	const configRecord = config as Record<string, unknown>;
	for (const key of SUBNODE_KEYS) {
		if (key in configRecord && configRecord[key] !== undefined) {
			liftedSubnodes ??= { ...(config.subnodes ?? {}) };
			(liftedSubnodes as Record<string, unknown>)[key] = configRecord[key];
			delete configRecord[key];
		}
	}
	if (liftedSubnodes) {
		config.subnodes = liftedSubnodes;
	}

	return config;
}

/**
 * Unified compact node factory for triggers, action nodes, control-flow nodes, and AI subnodes.
 *
 * @example
 * n('webhook@2.1', 'Lead Webhook', { path: 'leads', httpMethod: 'POST' })
 * n('slack@2.3', 'Alert', { resource: 'message', operation: 'post' }, { creds: { slackApi: 'Slack' } })
 * n('ai:agent@3.1', 'Assistant', { promptType: 'define', text: '={{ $json.msg }}' }, { model })
 */
export function n(
	spec: string,
	nameOrParams?: string | IDataObject,
	paramsOrOpts?: IDataObject | CompactNodeOptions,
	opts?: CompactNodeOptions,
): NodeInstance<string, string, unknown> | TriggerInstance<string, string, unknown> {
	const { type, version, defaultParams } = resolveNodeSpec(spec);

	let name: string | undefined;
	let parameters: IDataObject | undefined;
	let nodeOpts: CompactNodeOptions | undefined;

	if (typeof nameOrParams === 'string') {
		name = nameOrParams;
		parameters = paramsOrOpts as IDataObject | undefined;
		nodeOpts = opts;
	} else if (nameOrParams !== undefined && isRecord(nameOrParams)) {
		parameters = nameOrParams;
		nodeOpts = paramsOrOpts as CompactNodeOptions | undefined;
	}

	const mergedParameters: IDataObject | undefined = defaultParams
		? { ...defaultParams, ...(parameters ?? {}) }
		: parameters;

	const normalizedOpts = normalizeCompactOptions(nodeOpts);
	const config: NodeConfig = {
		...normalizedOpts,
		...(name !== undefined ? { name } : {}),
		...(mergedParameters !== undefined ? { parameters: mergedParameters } : {}),
	};

	if (isTriggerNodeType(type)) {
		return trigger({
			type,
			version,
			config,
			...(config.output ? { output: config.output } : {}),
		});
	}

	return node({
		type,
		version,
		config,
		...(config.output ? { output: config.output } : {}),
	});
}

/**
 * Build canonical n8n Set (Edit Fields v3.x) parameters from a flat field map.
 *
 * @example
 * fields({ email: '={{ $json.email }}', score: ['={{ $json.score }}', 'number'] }, true)
 */
export function fields(
	map: Record<string, CompactFieldEntry>,
	includeOther?: boolean,
	extra?: IDataObject,
): IDataObject {
	const assignments = Object.entries(map).map(([name, raw]) => {
		if (
			Array.isArray(raw) &&
			raw.length >= 2 &&
			typeof raw[1] === 'string' &&
			VALID_ASSIGNMENT_TYPES.has(raw[1])
		) {
			const id = typeof raw[2] === 'string' ? raw[2] : name;
			return { id, name, value: raw[0], type: raw[1] };
		}
		const inferredType: CompactAssignmentType =
			typeof raw === 'number' ? 'number' : typeof raw === 'boolean' ? 'boolean' : 'string';
		return { id: name, name, value: raw, type: inferredType };
	});

	const result: IDataObject = {
		mode: 'manual',
		...(includeOther !== undefined ? { includeOtherFields: includeOther } : {}),
		assignments: { assignments },
		...extra,
	};

	return result;
}

function parseCompactOperator(
	rawOp: string,
	right: unknown,
): { type: string; operation: string; singleValue?: boolean } {
	let explicitType: string | undefined;
	let opPart = rawOp;
	const colonIdx = rawOp.indexOf(':');
	if (colonIdx > 0) {
		explicitType = rawOp.slice(0, colonIdx);
		opPart = rawOp.slice(colonIdx + 1);
	}

	const operation = OP_ALIASES[opPart] ?? opPart;
	const type =
		explicitType ??
		(BOOLEAN_OPS.has(operation) || typeof right === 'boolean'
			? 'boolean'
			: NUMERIC_OPS.has(operation) || typeof right === 'number'
				? 'number'
				: 'string');

	const op: { type: string; operation: string; singleValue?: boolean } = { type, operation };
	if (UNARY_OPS.has(operation) && right === undefined) {
		op.singleValue = true;
	}
	return op;
}

/**
 * Format an operator `{ type, operation }` back to its shortest compact string.
 */
export function formatCompactOperator(type: string, operation: string, right: unknown): string {
	const shortOp = REVERSE_OP_ALIASES[operation] ?? operation;
	const inferredType =
		BOOLEAN_OPS.has(operation) || typeof right === 'boolean'
			? 'boolean'
			: NUMERIC_OPS.has(operation) || typeof right === 'number'
				? 'number'
				: 'string';

	return type === inferredType ? shortOp : `${type}:${shortOp}`;
}

function buildFilterValue(
	conds: CompactConditionTuple[],
	combinator: 'and' | 'or',
	opts?: Omit<WhenOptions, 'options'>,
): IDataObject {
	const filterOptions: IDataObject = {
		caseSensitive: opts?.caseSensitive ?? true,
		leftValue: '',
		typeValidation: opts?.loose ? 'loose' : 'strict',
		...(opts?.version !== undefined ? { version: opts.version } : {}),
	};

	const builtConditions = conds.map(([left, op, right], idx) => {
		const parsedOp = parseCompactOperator(op, right);
		const entry: IDataObject = {
			id: `c${idx}`,
			leftValue: left as IDataObject[string],
			operator: parsedOp,
		};
		if (right !== undefined) {
			entry.rightValue = right as IDataObject[string];
		} else if (!parsedOp.singleValue) {
			entry.rightValue = '';
		}
		return entry;
	});

	return {
		options: filterOptions,
		conditions: builtConditions,
		combinator,
	};
}

/**
 * Build canonical n8n IF / Filter v2.x `parameters` from concise condition tuples.
 *
 * @example
 * when('={{ $json.score }}', '>=', 80)
 * when([['={{ $json.a }}', 'eq', 'x'], ['={{ $json.b }}', 'array:notEmpty']], 'and')
 */
export function when(
	leftOrList: unknown | CompactConditionTuple[],
	opOrCombinator?: string,
	rightOrOpts?: unknown,
	opts?: WhenOptions,
): IDataObject {
	let conds: CompactConditionTuple[];
	let combinator: 'and' | 'or' = 'and';
	let whenOpts: WhenOptions | undefined;

	if (Array.isArray(leftOrList) && Array.isArray(leftOrList[0])) {
		conds = leftOrList as CompactConditionTuple[];
		if (opOrCombinator === 'and' || opOrCombinator === 'or') {
			combinator = opOrCombinator;
			whenOpts = rightOrOpts as WhenOptions | undefined;
		} else if (isRecord(opOrCombinator)) {
			whenOpts = opOrCombinator as unknown as WhenOptions;
		}
	} else {
		const op = typeof opOrCombinator === 'string' ? opOrCombinator : 'eq';
		const parsedOp = parseCompactOperator(op, undefined);
		if (
			parsedOp.singleValue &&
			opts === undefined &&
			isRecord(rightOrOpts) &&
			('caseSensitive' in rightOrOpts ||
				'loose' in rightOrOpts ||
				'version' in rightOrOpts ||
				'options' in rightOrOpts)
		) {
			conds = [[leftOrList, op]];
			whenOpts = rightOrOpts as WhenOptions;
		} else {
			conds = [[leftOrList, op, rightOrOpts]];
			whenOpts = opts;
		}
	}

	const result: IDataObject = {
		conditions: buildFilterValue(conds, combinator, whenOpts),
	};
	if (whenOpts?.options) {
		result.options = whenOpts.options;
	}
	return result;
}

/**
 * Build canonical n8n Switch v3.x `parameters` from concise rule tuples.
 *
 * @example
 * cases([
 *   ['urgent', '={{ $json.priority }}', 'eq', 'urgent'],
 *   ['normal', '={{ $json.priority }}', 'eq', 'normal'],
 * ], { fallback: true })
 */
export function cases(ruleList: CompactSwitchRule[], opts?: CasesOptions): IDataObject {
	const baseOpts: Omit<WhenOptions, 'options'> = {
		caseSensitive: opts?.caseSensitive,
		loose: opts?.loose,
		version: opts?.version,
	};

	const values = ruleList.map((rule) => {
		const outputKey = rule[0];
		let conds: CompactConditionTuple[];
		let combinator: 'and' | 'or' = 'and';
		let ruleOpts = baseOpts;

		if (Array.isArray(rule[1]) && Array.isArray(rule[1][0])) {
			conds = rule[1] as CompactConditionTuple[];
			combinator = (rule[2] as 'and' | 'or' | undefined) ?? 'and';
			if (rule[3]) {
				ruleOpts = { ...baseOpts, ...rule[3] };
			}
		} else {
			conds = [[rule[1], rule[2] as string, rule[3]]];
		}

		const built: IDataObject = {
			...(outputKey !== null && outputKey !== '' ? { outputKey } : {}),
			conditions: buildFilterValue(conds, combinator, ruleOpts),
		};
		return built;
	});

	const options: IDataObject = { ...(opts?.options ?? {}) };
	if (opts?.fallback === true) {
		options.fallbackOutput = 'extra';
	} else if (typeof opts?.fallback === 'string') {
		options.fallbackOutput = 'extra';
		options.renameFallbackOutput = opts.fallback;
	}

	const result: IDataObject = {
		rules: { values },
	};
	if (Object.keys(options).length > 0) {
		result.options = options;
	}
	return result;
}

/**
 * Build a Resource Locator parameter object (`{ __rl: true, mode, value }`).
 */
export function rl(mode: string, value: string | number): IDataObject {
	return { __rl: true, mode, value };
}

/** Concise alias for `newCredential(name, id?)`. */
export const cred = newCredential;

/** Concise alias for `placeholder(hint)`. */
export const ph = placeholder;

/** Concise alias for `nodeJson(node, path)`. */
export const ref = nodeJson;
