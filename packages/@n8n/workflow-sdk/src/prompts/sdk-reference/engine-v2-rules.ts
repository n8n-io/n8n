import {
	AI_AGENT_NODE_TYPE,
	AI_SUB_NODE_DENYLIST,
	checkEngineV2Eligibility,
	MIN_AI_AGENT_VERSION,
	NODE_TYPE_DENYLIST,
	type EngineV2EligibilityWorkflow,
} from '@n8n/workflow-engine-check';
import { NodeConnectionTypes, type INode } from 'n8n-workflow';

import {
	ENGINE_V2_NODE_SETTING_RULES,
	isEngineV2NodeSettingCode,
	type EngineV2NodeSettingCode,
	type EngineV2NodeSettingRule,
} from '../../validation/engine-v2-support';

type NodeSettings = Partial<Pick<INode, 'retryOnFail' | 'onError'>>;

type ProbeNode = Pick<INode, 'type'> &
	Partial<Pick<INode, 'typeVersion' | 'parameters' | 'alwaysOutputData' | 'executeOnce'>> &
	NodeSettings;

/**
 * One probe node for each node setting rule. A rule goes into the prompt only while the
 * engine check blocks its probe, so the text drops a rule when engine v2 supports the setting.
 */
const NODE_SETTING_PROBES: Record<EngineV2NodeSettingCode, NodeSettings> = {
	RETRY_ON_FAIL: { retryOnFail: true },
	CONTINUE_ERROR_OUTPUT: { onError: 'continueErrorOutput' },
};

/**
 * Workflow-level limits that the node lists do not show. Each probe is a small workflow
 * that has the limit. A limit goes into the prompt only while the engine check blocks
 * its probe, so the text drops a limit when engine v2 supports it.
 */
export type EngineV2LimitId =
	| 'community-nodes'
	| 'merge-choose-branch'
	| 'loop-always-output-data'
	| 'loop-execute-once';

const LIMIT_PROBES: Array<{
	id: EngineV2LimitId;
	text: string;
	workflow: EngineV2EligibilityWorkflow;
}> = [
	{
		id: 'community-nodes',
		text: 'community and custom nodes',
		workflow: probeWorkflow({ type: 'n8n-nodes-community-probe.probe' }),
	},
	{
		id: 'merge-choose-branch',
		text: 'the Merge mode "Choose Branch"',
		workflow: probeWorkflow({
			type: 'n8n-nodes-base.merge',
			typeVersion: 3,
			parameters: { mode: 'chooseBranch' },
		}),
	},
	// The engine runs a Loop Over Items node itself, so these settings stay blocked there.
	{
		id: 'loop-always-output-data',
		text: 'Always Output Data (`alwaysOutputData`) on a Loop Over Items node',
		workflow: loopProbeWorkflow({ alwaysOutputData: true }),
	},
	{
		id: 'loop-execute-once',
		text: 'Execute Once (`executeOnce`) on a Loop Over Items node',
		workflow: loopProbeWorkflow({ executeOnce: true }),
	},
];

function probeWorkflow(
	node: ProbeNode = { type: 'n8n-nodes-base.noOp' },
): EngineV2EligibilityWorkflow {
	const { typeVersion, parameters, ...rest } = node;
	return {
		nodes: [
			{
				id: 'probe-trigger',
				name: 'Trigger',
				type: 'n8n-nodes-base.manualTrigger',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			},
			{
				...rest,
				id: 'probe-node',
				name: 'Probe',
				typeVersion: typeVersion ?? 1,
				position: [200, 0],
				parameters: parameters ?? {},
			},
		],
		connections: { Trigger: { main: [[{ node: 'Probe', type: 'main', index: 0 }]] } },
		settings: {},
	};
}

/** A Loop Over Items node with a body that returns to it, so only `settings` can block it. */
function loopProbeWorkflow(
	settings: Partial<Pick<INode, 'alwaysOutputData' | 'executeOnce'>>,
): EngineV2EligibilityWorkflow {
	const workflow = probeWorkflow({
		type: 'n8n-nodes-base.splitInBatches',
		typeVersion: 3,
		...settings,
	});
	return {
		...workflow,
		nodes: [
			...workflow.nodes,
			{
				id: 'probe-body',
				name: 'Body',
				type: 'n8n-nodes-base.noOp',
				typeVersion: 1,
				position: [400, 0],
				parameters: {},
			},
		],
		connections: {
			...workflow.connections,
			Probe: { main: [[], [{ node: 'Body', type: 'main', index: 0 }]] },
			Body: { main: [[{ node: 'Probe', type: 'main', index: 0 }]] },
		},
	};
}

function isBlocked(workflow: EngineV2EligibilityWorkflow): boolean {
	return checkEngineV2Eligibility(workflow).reasons.some(
		(reason) => reason.severity === 'blocking',
	);
}

/**
 * The node types that engine v2 does not run yet, from the engine check. A package
 * prefix hides the types that it already covers.
 */
function unsupportedNodeTypes(): string[] {
	const prefixes = NODE_TYPE_DENYLIST.filter((entry) => entry.type.endsWith('.')).map(
		(entry) => entry.type,
	);
	const types = NODE_TYPE_DENYLIST.filter(
		(entry) =>
			!entry.type.endsWith('.') && !prefixes.some((prefix) => entry.type.startsWith(prefix)),
	).map((entry) => `\`${entry.type}\``);
	return [
		...new Set(types),
		...prefixes.map((prefix) => `every node whose type starts with \`${prefix}\``),
	];
}

/**
 * The SDK helper that connects a sub-node of each connection type. The prompt names the
 * helper, not the connection type.
 */
const SUB_NODE_HELPERS: Readonly<Record<string, string>> = {
	[NodeConnectionTypes.AiDocument]: 'documentLoader()',
	[NodeConnectionTypes.AiEmbedding]: 'embedding()',
	[NodeConnectionTypes.AiLanguageModel]: 'languageModel()',
	[NodeConnectionTypes.AiMemory]: 'memory()',
	[NodeConnectionTypes.AiOutputParser]: 'outputParser()',
	[NodeConnectionTypes.AiReranker]: 'reranker()',
	[NodeConnectionTypes.AiRetriever]: 'retriever()',
	[NodeConnectionTypes.AiTextSplitter]: 'textSplitter()',
	[NodeConnectionTypes.AiTool]: 'tool()',
	[NodeConnectionTypes.AiVectorStore]: 'vectorStore()',
};

function describeType(type: string): string {
	if (type === '*') return 'every node';
	const wildcards = type.split('*').length - 1;
	if (wildcards === 0) return `\`${type}\``;
	if (wildcards === 1 && type.endsWith('*')) {
		return `every node whose type starts with \`${type.slice(0, -1)}\``;
	}
	return `every node whose type matches \`${type}\` (\`*\` is any text)`;
}

/**
 * The AI Agent and the sub-nodes that engine v2 does not run, from the sub-node denylist
 * of the engine check. The AI Agent is the exception to the package prefix in the node
 * type line.
 */
function supportedAiNodesLine(): string {
	const groups = new Map<string, string[]>();
	for (const entry of AI_SUB_NODE_DENYLIST) {
		let key = 'with every SDK helper';
		if (entry.connectionType !== undefined) {
			const helper = SUB_NODE_HELPERS[entry.connectionType];
			if (helper === undefined) {
				throw new Error(`No SDK helper for the sub-node connection type "${entry.connectionType}"`);
			}
			key = `\`${helper}\``;
		}
		const types = groups.get(key) ?? [];
		types.push(describeType(entry.type));
		groups.set(key, types);
	}
	const denied = [...groups].map(([key, types]) => `${key}: ${types.join(', ')}`);
	return `- Engine v2 runs the AI Agent (\`${AI_AGENT_NODE_TYPE}\`) of version ${MIN_AI_AGENT_VERSION} or later. It runs every sub-node of the AI Agent except these, by SDK helper: ${denied.join('; ')}. It also does not run sub-nodes from community packages, or a node as a tool when it does not run that node. Do not set \`retryOnFail\` or \`executeOnce\` on a sub-node, or \`onError\` on a tool: engine v2 does not support these settings on sub-nodes yet.`;
}

let cachedSettingRules:
	| Partial<Record<EngineV2NodeSettingCode, EngineV2NodeSettingRule>>
	| undefined;

/**
 * The node setting rules that the engine check still blocks. Callers that give the v2
 * way for a setting use this, so the advice stops when engine v2 supports the setting.
 */
export function getBlockedEngineV2NodeSettingRules(): Partial<
	Record<EngineV2NodeSettingCode, EngineV2NodeSettingRule>
> {
	cachedSettingRules ??= Object.fromEntries(
		Object.entries(ENGINE_V2_NODE_SETTING_RULES).filter(
			([code]) =>
				isEngineV2NodeSettingCode(code) &&
				isBlocked(probeWorkflow({ type: 'n8n-nodes-base.noOp', ...NODE_SETTING_PROBES[code] })),
		),
	);
	return cachedSettingRules;
}

let cachedBlockedLimits: ReadonlySet<EngineV2LimitId> | undefined;

/**
 * The workflow-level limits that the engine check still blocks. Callers that change
 * their advice for a limit use this, so the change stops when engine v2 supports it.
 */
export function getBlockedEngineV2Limits(): ReadonlySet<EngineV2LimitId> {
	cachedBlockedLimits ??= new Set(
		LIMIT_PROBES.filter((probe) => isBlocked(probe.workflow)).map((probe) => probe.id),
	);
	return cachedBlockedLimits;
}

let cachedRules: string | undefined;

/**
 * Rules for workflow code that runs on engine v2. Each line comes from
 * `@n8n/workflow-engine-check` (its denylist or a probe), and the node setting lines use
 * the same text as the `ENGINE_V2_*` validation errors. So the rules change when engine
 * v2 gets a feature.
 */
export function getEngineV2BuildRules(): string {
	cachedRules ??= buildEngineV2BuildRules();
	return cachedRules;
}

function buildEngineV2BuildRules(): string {
	const lines: string[] = [];

	const nodeTypes = unsupportedNodeTypes();
	if (nodeTypes.length > 0) {
		lines.push(`- Engine v2 does not run these nodes yet: ${nodeTypes.join(', ')}.`);
	}
	lines.push(supportedAiNodesLine());

	const blockedLimits = getBlockedEngineV2Limits();
	const limits = LIMIT_PROBES.filter((probe) => blockedLimits.has(probe.id)).map(
		(probe) => probe.text,
	);
	if (limits.length > 0) {
		lines.push(`- Engine v2 does not support ${limits.join(', ')} yet.`);
	}

	const settingLines = Object.values(getBlockedEngineV2NodeSettingRules()).map(
		(rule) => `  - ${rule.setting}: ${rule.text}`,
	);
	if (settingLines.length > 0) {
		lines.push(
			"- Engine v2 rejects these node settings. Do not set them, and use the v2 way. The build check returns the same text. `onError: 'continueRegularOutput'` is v2-safe.",
			...settingLines,
		);
	}

	lines.push(
		'- The build checks the workflow against engine v2 and returns each other problem with its fix.',
	);
	return lines.join('\n');
}
