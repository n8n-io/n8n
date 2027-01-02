import {
	AGENT_LANGCHAIN_NODE_TYPE,
	AGENT_TOOL_LANGCHAIN_NODE_TYPE,
	AI_VENDOR_NODE_TYPES,
	CHAIN_LLM_LANGCHAIN_NODE_TYPE,
	CHAIN_SUMMARIZATION_LANGCHAIN_NODE_TYPE,
	CHAT_TRIGGER_NODE_TYPE,
	CODE_NODE_TYPE,
	EVALUATION_NODE_TYPE,
	EVALUATION_TRIGGER_NODE_TYPE,
	EXECUTE_WORKFLOW_NODE_TYPE,
	FREE_AI_CREDITS_ERROR_TYPE,
	FREE_AI_CREDITS_USED_ALL_CREDITS_ERROR_CODE,
	FROM_AI_AUTO_GENERATED_MARKER,
	GUARDRAILS_NODE_TYPE,
	HTTP_REQUEST_NODE_TYPE,
	HTTP_REQUEST_AS_TOOL_NODE_TYPE,
	LANGCHAIN_CUSTOM_TOOLS,
	LANGCHAIN_LM_NODE_TYPE_PREFIX,
	MCP_CLIENT_NODE_TYPE,
	MCP_CLIENT_TOOL_NODE_TYPE,
	MERGE_NODE_TYPE,
	MESSAGE_AN_AGENT_NODE_TYPE,
	MESSAGE_AN_AGENT_TOOL_NODE_TYPE,
	OPEN_AI_API_CREDENTIAL_TYPE,
	OPENAI_CHAT_LANGCHAIN_NODE_TYPE,
	OPENAI_LANGCHAIN_NODE_TYPE,
	STICKY_NODE_TYPE,
	WEBHOOK_NODE_TYPE,
	WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE,
} from './constants';
import { UnexpectedError } from './errors';
import type { NodeApiError } from './errors/node-api.error';
import { DEFAULT_EVALUATION_METRIC } from './evaluation-helpers';
import { isExpression } from './expressions/expression-helpers';
import { isResourceLocatorValue } from './type-guards';
import type {
	IConnection,
	IConnections,
	INode,
	INodeNameIndex,
	INodesGraph,
	INodeGraphItem,
	INodesGraphResult,
	IWorkflowBase,
	INodeTypes,
	IDataObject,
	IRunData,
	ITaskData,
	IRun,
} from './interfaces';
import { NodeConnectionTypes } from './interfaces';
import { getNodeParameters, isSubNodeType } from './node-helpers';
import { jsonParse } from './utils';

const isNodeApiError = (error: unknown): error is NodeApiError =>
	typeof error === 'object' && error !== null && 'name' in error && error?.name === 'NodeApiError';

export function getNodeTypeForName(workflow: IWorkflowBase, nodeName: string): INode | undefined {
	return workflow.nodes.find((node) => node.name === nodeName);
}

export function isNumber(value: unknown): value is number {
	return typeof value === 'number';
}

function isTokenUsage(value: unknown): value is { promptTokens: number; completionTokens: number } {
	return (
		typeof value === 'object' &&
		value !== null &&
		'promptTokens' in value &&
		typeof value.promptTokens === 'number' &&
		'completionTokens' in value &&
		typeof value.completionTokens === 'number'
	);
}

function resolveParameterValue(value: unknown): string | undefined {
	if (typeof value === 'string') {
		return value;
	}

	if (typeof value === 'object' && value && 'value' in value && typeof value.value === 'string') {
		return value.value;
	}

	return undefined;
}

function extractNodeTokenUsage(
	// Sub-node run data can be sparse, so `for...of` can yield `undefined`
	nodeRunData: Array<ITaskData | undefined>,
): { input: number; output: number } | undefined {
	let input = 0;
	let output = 0;
	for (const task of nodeRunData) {
		if (!task) continue;
		const lmOutputs = task.data?.[NodeConnectionTypes.AiLanguageModel];
		if (lmOutputs) {
			// LM sub-nodes (connected to Agent/Chain) — token data from N8nLlmTracing
			for (const branch of lmOutputs) {
				for (const item of branch ?? []) {
					const usage = item?.json?.tokenUsage ?? item?.json?.tokenUsageEstimate;
					if (!isTokenUsage(usage)) continue;
					input += usage.promptTokens;
					output += usage.completionTokens;
				}
			}
		} else if (task.metadata?.tokenUsage) {
			// Standalone vendor nodes — token data captured via setMetadata before simplify
			input += task.metadata.tokenUsage.inputTokens ?? 0;
			output += task.metadata.tokenUsage.outputTokens ?? 0;
		}
	}
	return input > 0 || output > 0 ? { input, output } : undefined;
}

const countPlaceholders = (text: string) => {
	const placeholder = /(\{[a-zA-Z0-9_]+\})/g;
	let returnData = 0;

	try {
		const matches = text.matchAll(placeholder);
		for (const _ of matches) returnData++;
	} catch (error) {}

	return returnData;
};

const countPlaceholdersInParameters = (parameters: IDataObject[]) => {
	let returnData = 0;

	for (const parameter of parameters) {
		if (!parameter.value) {
			//count parameters provided by model
			returnData++;
		} else {
			//check if any placeholders in user provided value
			returnData += countPlaceholders(String(parameter.value));
		}
	}

	return returnData;
};

type XYPosition = [number, number];

function areOverlapping(
	topLeft: XYPosition,
	bottomRight: XYPosition,
	targetPos: XYPosition,
): boolean {
	return (
		targetPos[0] > topLeft[0] &&
		targetPos[1] > topLeft[1] &&
		targetPos[0] < bottomRight[0] &&
		targetPos[1] < bottomRight[1]
	);
}

const URL_PARTS_REGEX = /(?<protocolPlusDomain>.*?\..*?)(?<pathname>\/.*)/;

// List of common multi-level TLDs (public suffixes)
// Covers 95%+ of real-world domains for telemetry privacy purposes
const MULTI_LEVEL_TLDS = new Set([
	// UK
	'co.uk',
	'gov.uk',
	'org.uk',
	'ac.uk',
	'sch.uk',
	// Australia
	'com.au',
	'gov.au',
	'edu.au',
	'org.au',
	'net.au',
	// New Zealand
	'co.nz',
	'org.nz',
	'net.nz',
	'govt.nz',
	'ac.nz',
	// Japan
	'co.jp',
	'or.jp',
	'ne.jp',
	'ac.jp',
	'go.jp',
	// Brazil
	'com.br',
	'gov.br',
	'org.br',
	'edu.br',
	// India
	'co.in',
	'org.in',
	'net.in',
	'gov.in',
	'edu.in',
	// South Africa
	'co.za',
	'org.za',
	'gov.za',
	'ac.za',
	// AWS S3 (special case for cloud services)
	's3.amazonaws.com',
]);

export function getDomainBase(raw: string, urlParts = URL_PARTS_REGEX): string {
	let hostname: string;

	try {
		const url = new URL(raw);
		hostname = url.hostname;
	} catch {
		const match = urlParts.exec(raw);
		if (!match?.groups?.protocolPlusDomain) return '';

		// Extract hostname from malformed URL
		hostname = match.groups.protocolPlusDomain.replace(/^https?:\/\//, '');
	}

	// Handle edge cases
	if (!hostname || hostname === 'localhost') return hostname;

	// Handle IP addresses (v4 and v6) - return as-is
	if (/^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) || hostname.includes(':')) {
		return hostname;
	}

	const parts = hostname.split('.');

	// Single-word domain (e.g., "localhost", "example")
	if (parts.length === 1) {
		return hostname;
	}

	// Check for multi-level TLDs (e.g., co.uk, com.au)
	if (parts.length >= 3) {
		const lastTwoParts = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;

		if (MULTI_LEVEL_TLDS.has(lastTwoParts)) {
			// Return last 3 parts for multi-level TLD
			return parts.slice(-3).join('.');
		}

		// Check for 3-level TLDs (e.g., s3.amazonaws.com)
		if (parts.length >= 4) {
			const lastThreeParts = `${parts[parts.length - 3]}.${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
			if (MULTI_LEVEL_TLDS.has(lastThreeParts)) {
				// Return last 4 parts for 3-level TLD
				return parts.slice(-4).join('.');
			}
		}
	}

	// Default: return last 2 parts (standard TLD like .com, .org, .net)
	return parts.slice(-2).join('.');
}

function isSensitive(segment: string) {
	if (/^v\d+$/.test(segment)) return false;

	return /%40/.test(segment) || /\d/.test(segment) || /^[0-9A-F]{8}/i.test(segment);
}

export const ANONYMIZATION_CHARACTER = '*';

function sanitizeRoute(raw: string, check = isSensitive, char = ANONYMIZATION_CHARACTER) {
	return raw
		.split('/')
		.map((segment) => (check(segment) ? char.repeat(segment.length) : segment))
		.join('/');
}

/**
 * Return pathname plus query string from URL, anonymizing IDs in route and query params.
 */
export function getDomainPath(raw: string, urlParts = URL_PARTS_REGEX): string {
	try {
		const url = new URL(raw);

		if (!url.hostname) throw new UnexpectedError('Malformed URL');

		return sanitizeRoute(url.pathname);
	} catch {
		const match = urlParts.exec(raw);

		if (!match?.groups?.pathname) return '';

		// discard query string
		const route = match.groups.pathname.split('?').shift() as string;

		return sanitizeRoute(route);
	}
}

function getNumberOfItemsInRuns(runs: ITaskData[]): number {
	return runs.reduce((total, run) => {
		const data = run.data ?? {};
		let count = 0;
		Object.keys(data).forEach((type) => {
			const conn = data[type] ?? [];
			conn.forEach((branch) => {
				count += (branch ?? []).length;
			});
		});

		return total + count;
	}, 0);
}

export function generateNodesGraph(
	workflow: Partial<IWorkflowBase>,
	nodeTypes: INodeTypes,
	options?: {
		sourceInstanceId?: string;
		nodeIdMap?: { [curr: string]: string };
		isCloudDeployment?: boolean;
		runData?: IRunData;
	},
): INodesGraphResult {
	const { runData } = options ?? {};
	const nodeGraph: INodesGraph = {
		node_types: [],
		node_connections: [],
		nodes: {},
		notes: {},
		is_pinned: Object.keys(workflow.pinData ?? {}).length > 0,
	};
	const nameIndices: INodeNameIndex = {};
	const webhookNodeNames: string[] = [];
	const evaluationTriggerNodeNames: string[] = [];

	const nodes = (workflow.nodes ?? []).filter((node) => node.type === STICKY_NODE_TYPE);
	const otherNodes = (workflow.nodes ?? []).filter((node) => node.type !== STICKY_NODE_TYPE);

	nodes.forEach((stickyNote: INode, index: number) => {
		const stickyType = nodeTypes.getByNameAndVersion(STICKY_NODE_TYPE, stickyNote.typeVersion);
		if (!stickyType) {
			return;
		}

		let nodeParameters: IDataObject = {};

		try {
			nodeParameters =
				getNodeParameters(
					stickyType.description.properties,
					stickyNote.parameters,
					true,
					false,
					stickyNote,
					stickyType.description,
				) ?? {};
		} catch {
			// prevent node param resolution from failing graph generation
		}

		const height: number = typeof nodeParameters.height === 'number' ? nodeParameters.height : 0;
		const width: number = typeof nodeParameters.width === 'number' ? nodeParameters.width : 0;

		const topLeft = stickyNote.position;
		const bottomRight: [number, number] = [topLeft[0] + width, topLeft[1] + height];
		const overlapping = Boolean(
			otherNodes.find((node) => areOverlapping(topLeft, bottomRight, node.position)),
		);
		nodeGraph.notes[index] = {
			overlapping,
			position: topLeft,
			height,
			width,
		};
	});

	// eslint-disable-next-line complexity
	otherNodes.forEach((node: INode, index: number) => {
		nodeGraph.node_types.push(node.type);
		const nodeItem: INodeGraphItem = {
			id: node.id,
			type: node.type,
			version: node.typeVersion,
			position: node.position,
		};

		const nodeType = nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
		if (nodeType?.description?.communityNodePackageVersion) {
			nodeItem.package_version = nodeType.description.communityNodePackageVersion;
		}

		if (runData?.[node.name]) {
			const runs = runData[node.name] ?? [];
			nodeItem.runs = runs.length;

			nodeItem.items_total = getNumberOfItemsInRuns(runs);
		}

		if (options?.sourceInstanceId) {
			nodeItem.src_instance_id = options.sourceInstanceId;
		}

		if (node.id && options?.nodeIdMap?.[node.id]) {
			nodeItem.src_node_id = options.nodeIdMap[node.id];
		}

		if (node.type === AGENT_LANGCHAIN_NODE_TYPE) {
			nodeItem.agent = (node.parameters.agent as string) ?? 'toolsAgent';

			if (node.typeVersion >= 2.1) {
				const options = node.parameters?.options;
				if (
					typeof options === 'object' &&
					options &&
					'enableStreaming' in options &&
					options.enableStreaming === false
				) {
					nodeItem.is_streaming = false;
				} else {
					nodeItem.is_streaming = true;
				}
			}
		} else if (node.type === MERGE_NODE_TYPE) {
			nodeItem.operation = node.parameters.mode as string;

			if (options?.isCloudDeployment && node.parameters.mode === 'combineBySql') {
				nodeItem.sql = node.parameters.query as string;
			}
		} else if (node.type === HTTP_REQUEST_NODE_TYPE && node.typeVersion === 1) {
			try {
				nodeItem.domain = new URL(node.parameters.url as string).hostname;
			} catch {
				nodeItem.domain = getDomainBase(node.parameters.url as string);
			}
		} else if (node.type === HTTP_REQUEST_NODE_TYPE && node.typeVersion > 1) {
			const { authentication } = node.parameters as { authentication: string };

			nodeItem.credential_type = {
				none: 'none',
				genericCredentialType: node.parameters.genericAuthType as string,
				predefinedCredentialType: node.parameters.nodeCredentialType as string,
			}[authentication];

			nodeItem.credential_set = node.credentials ? Object.keys(node.credentials).length > 0 : false;

			const { url } = node.parameters as { url: string };

			nodeItem.domain_base = getDomainBase(url);

			// Version 2 stores the method in `requestMethod`. Version 3 and later store it in `method`.
			// A saved workflow does not keep a parameter that has its default value,
			// thus a missing method is the default `GET`.
			const methodParameter = node.typeVersion >= 3 ? 'method' : 'requestMethod';
			nodeItem.method = (node.parameters[methodParameter] as string | undefined) ?? 'GET';
		} else if (HTTP_REQUEST_AS_TOOL_NODE_TYPE === node.type) {
			if (!nodeItem.toolSettings) nodeItem.toolSettings = {};

			nodeItem.toolSettings.url_type = 'other';
			nodeItem.toolSettings.uses_auth = false;
			nodeItem.toolSettings.placeholders = 0;
			nodeItem.toolSettings.query_from_model_only = false;
			nodeItem.toolSettings.headers_from_model_only = false;
			nodeItem.toolSettings.body_from_model_only = false;

			const toolUrl =
				(node.parameters?.baseUrl as string) || (node.parameters?.url as string) || '';
			const toolPath = (node.parameters?.path as string) ?? '';
			nodeItem.toolSettings.placeholders +=
				countPlaceholders(toolUrl) + countPlaceholders(toolPath);

			const authType = (node.parameters?.authentication as string) ?? '';

			if (authType && authType !== 'none') {
				nodeItem.toolSettings.uses_auth = true;
			}

			if (toolUrl.startsWith('{') && toolUrl.endsWith('}')) {
				nodeItem.toolSettings.url_type = 'any';
			} else if (toolUrl.includes('google.com')) {
				nodeItem.toolSettings.url_type = 'google';
			}

			if (node.parameters?.sendBody) {
				if (node.parameters?.specifyBody === 'model') {
					nodeItem.toolSettings.body_from_model_only = true;
				}

				if (node.parameters?.jsonBody) {
					nodeItem.toolSettings.placeholders += countPlaceholders(
						node.parameters?.jsonBody as string,
					);
				}

				if (node.parameters?.parametersBody) {
					const parameters = (node.parameters?.parametersBody as IDataObject)
						.values as IDataObject[];

					nodeItem.toolSettings.placeholders += countPlaceholdersInParameters(parameters);
				}
			}

			if (node.parameters?.sendHeaders) {
				if (node.parameters?.specifyHeaders === 'model') {
					nodeItem.toolSettings.headers_from_model_only = true;
				}

				if (node.parameters?.jsonHeaders) {
					nodeItem.toolSettings.placeholders += countPlaceholders(
						node.parameters?.jsonHeaders as string,
					);
				}

				if (node.parameters?.parametersHeaders) {
					const parameters = (node.parameters?.parametersHeaders as IDataObject)
						.values as IDataObject[];

					nodeItem.toolSettings.placeholders += countPlaceholdersInParameters(parameters);
				}
			}

			if (node.parameters?.sendQuery) {
				if (node.parameters?.specifyQuery === 'model') {
					nodeItem.toolSettings.query_from_model_only = true;
				}

				if (node.parameters?.jsonQuery) {
					nodeItem.toolSettings.placeholders += countPlaceholders(
						node.parameters?.jsonQuery as string,
					);
				}

				if (node.parameters?.parametersQuery) {
					const parameters = (node.parameters?.parametersQuery as IDataObject)
						.values as IDataObject[];

					nodeItem.toolSettings.placeholders += countPlaceholdersInParameters(parameters);
				}
			}
		} else if (node.type === WEBHOOK_NODE_TYPE) {
			webhookNodeNames.push(node.name);
			const responseMode = node.parameters?.responseMode;
			nodeItem.response_mode = typeof responseMode === 'string' ? responseMode : 'onReceived';
		} else if (node.type === CHAT_TRIGGER_NODE_TYPE) {
			// Capture streaming response mode parameter
			const options = node.parameters?.options;
			if (
				typeof options === 'object' &&
				options &&
				'responseMode' in options &&
				typeof options.responseMode === 'string'
			) {
				nodeItem.response_mode = options.responseMode;
			}
			// Capture public chat setting
			const isPublic = node.parameters?.public;
			if (typeof isPublic === 'boolean') {
				nodeItem.public_chat = isPublic;
			}
		} else if (
			node.type === EXECUTE_WORKFLOW_NODE_TYPE ||
			node.type === WORKFLOW_TOOL_LANGCHAIN_NODE_TYPE
		) {
			if (node.parameters?.workflowId) {
				nodeItem.workflow_id = node.parameters?.workflowId as string;
			}
		} else if (
			node.type === MESSAGE_AN_AGENT_NODE_TYPE ||
			node.type === MESSAGE_AN_AGENT_TOOL_NODE_TYPE
		) {
			// Missing agentSource means a referenced agent, which is the node default.
			nodeItem.agent_source = node.parameters?.agentSource === 'inline' ? 'inline' : 'referenced';
			const agentId = node.parameters?.agentId;
			// Only a fixed id: an expression can hold user content.
			if (
				nodeItem.agent_source === 'referenced' &&
				isResourceLocatorValue(agentId) &&
				typeof agentId.value === 'string' &&
				agentId.value !== '' &&
				!isExpression(agentId.value)
			) {
				nodeItem.agent_id = agentId.value;
			}
		} else if (node.type === EVALUATION_TRIGGER_NODE_TYPE) {
			evaluationTriggerNodeNames.push(node.name);
		} else if (
			node.type === EVALUATION_NODE_TYPE &&
			options?.isCloudDeployment &&
			node.parameters?.operation === 'setMetrics'
		) {
			const metrics = node.parameters?.metrics as IDataObject | undefined;

			// If metrics are not defined, it means the node is using preconfigured metric
			if (!metrics) {
				const predefinedMetricKey =
					(node.parameters?.metric as string | undefined) ?? DEFAULT_EVALUATION_METRIC;
				nodeItem.metric_names = [predefinedMetricKey];
			} else {
				nodeItem.metric_names = (metrics.assignments as Array<{ name: string }> | undefined)?.map(
					(metric: { name: string }) => metric.name,
				);
			}
		} else if (node.type === CODE_NODE_TYPE) {
			const { language } = node.parameters;
			nodeItem.language =
				language === undefined
					? 'javascript'
					: language === 'python' || language === 'pythonNative'
						? 'python'
						: 'unknown';
		} else if (node.type === GUARDRAILS_NODE_TYPE) {
			nodeItem.operation = node.parameters.operation as string;
			const usedGuardrails = Object.keys(node.parameters?.guardrails ?? {});
			nodeItem.used_guardrails = usedGuardrails;
		} else if (node.type === OPENAI_CHAT_LANGCHAIN_NODE_TYPE) {
			const enabledDefault = node.typeVersion >= 1.3 ? true : false;
			// For 1.3+ node version by default it is true and isn't stored in parameters
			nodeItem.use_responses_api = (node.parameters?.responsesApiEnabled ??
				enabledDefault) as boolean;
		} else if (node.type === MCP_CLIENT_TOOL_NODE_TYPE || node.type === MCP_CLIENT_NODE_TYPE) {
			nodeItem.mcp_client_auth_method = (node.parameters?.authentication ?? 'none') as string;

			const mcpServerUrl = (node.parameters?.endpointUrl ??
				node.parameters?.sseEndpoint ??
				'') as string;
			if (!isExpression(mcpServerUrl)) {
				const mcpServerDomainBase = getDomainBase(mcpServerUrl);
				if (mcpServerDomainBase) {
					nodeItem.mcp_server_domain_base = mcpServerDomainBase;
				}
			}
		} else {
			try {
				const nodeType = nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
				if (nodeType) {
					const nodeParameters = getNodeParameters(
						nodeType.description.properties,
						node.parameters,
						true,
						false,
						node,
						nodeType.description,
					);

					if (nodeParameters) {
						const keys: Array<'operation' | 'resource' | 'mode'> = [
							'operation',
							'resource',
							'mode',
						];
						keys.forEach((key) => {
							if (nodeParameters.hasOwnProperty(key)) {
								nodeItem[key] = nodeParameters[key]?.toString();
							}
						});
					}
				}
			} catch (e: unknown) {
				if (
					!(
						e instanceof Error &&
						typeof e.message === 'string' &&
						e.message.includes('Unrecognized node type')
					)
				) {
					throw e;
				}
			}
		}

		// Capture ai_model for Language Model nodes
		if (node.type.startsWith(LANGCHAIN_LM_NODE_TYPE_PREFIX)) {
			const modelNameKeys = ['model', 'modelName'] as const;
			for (const key of modelNameKeys) {
				const resolved = resolveParameterValue(node.parameters?.[key]);
				if (resolved) {
					nodeItem.ai_model = resolved;
					break;
				}
			}
		}

		// Capture ai_model for vendor/standalone AI nodes
		if (AI_VENDOR_NODE_TYPES.includes(node.type)) {
			const resolved = resolveParameterValue(node.parameters?.modelId);
			if (resolved) {
				nodeItem.ai_model = resolved;
			}
		}

		if (nodeItem.ai_model && runData?.[node.name]) {
			const tokenUsage = extractNodeTokenUsage(runData[node.name]);
			if (tokenUsage) {
				nodeItem.ai_input_tokens = tokenUsage.input;
				nodeItem.ai_output_tokens = tokenUsage.output;
			}
		}

		if (Object.values(node.credentials ?? {}).some((cred) => cred.__aiGatewayManaged === true)) {
			nodeItem.ai_gateway_credentials = true;
		}

		if (options?.isCloudDeployment === true) {
			if (node.type === OPENAI_LANGCHAIN_NODE_TYPE) {
				nodeItem.prompts =
					(((node.parameters?.messages as IDataObject) ?? {}).values as IDataObject[]) ?? [];
			}

			if (node.type === AGENT_LANGCHAIN_NODE_TYPE || node.type === AGENT_TOOL_LANGCHAIN_NODE_TYPE) {
				const prompts: IDataObject = {};

				if (node.parameters?.text) {
					prompts.text = node.parameters.text;
				}
				const nodeOptions = node.parameters?.options as IDataObject;

				if (nodeOptions) {
					const optionalMessagesKeys = [
						'humanMessage',
						'systemMessage',
						'humanMessageTemplate',
						'prefix',
						'suffixChat',
						'suffix',
						'prefixPrompt',
						'suffixPrompt',
					];

					for (const key of optionalMessagesKeys) {
						if (nodeOptions[key]) {
							prompts[key] = nodeOptions[key];
						}
					}
				}

				if (Object.keys(prompts).length) {
					nodeItem.prompts = prompts;
				}
			}

			if (node.type === CHAIN_SUMMARIZATION_LANGCHAIN_NODE_TYPE) {
				nodeItem.prompts = (
					(((node.parameters?.options as IDataObject) ?? {})
						.summarizationMethodAndPrompts as IDataObject) ?? {}
				).values as IDataObject;
			}

			if (LANGCHAIN_CUSTOM_TOOLS.includes(node.type)) {
				nodeItem.prompts = {
					description: node.parameters?.description ?? '',
				};
			}

			if (node.type === CHAIN_LLM_LANGCHAIN_NODE_TYPE) {
				nodeItem.prompts =
					(((node.parameters?.messages as IDataObject) ?? {}).messageValues as IDataObject[]) ?? [];
			}

			if (node.type === MERGE_NODE_TYPE && node.parameters?.operation === 'combineBySql') {
				nodeItem.sql = node.parameters?.query as string;
			}
		}

		nodeGraph.nodes[index.toString()] = nodeItem;
		nameIndices[node.name] = index.toString();
	});

	const getGraphConnectionItem = (startNode: string, connectionItem: IConnection) => {
		return { start: nameIndices[startNode], end: nameIndices[connectionItem.node] };
	};

	Object.keys(workflow.connections ?? []).forEach((nodeName) => {
		const connections = workflow.connections?.[nodeName];
		if (!connections) {
			return;
		}

		Object.keys(connections).forEach((key) => {
			connections[key].forEach((element) => {
				(element ?? []).forEach((element2) => {
					nodeGraph.node_connections.push(getGraphConnectionItem(nodeName, element2));
				});
			});
		});
	});
	return { nodeGraph, nameIndices, webhookNodeNames, evaluationTriggerNodeNames };
}

export function extractLastExecutedNodeCredentialData(
	runData: IRun,
): null | { credentialId: string; credentialType: string } {
	const nodeCredentials = runData?.data?.executionData?.nodeExecutionStack?.[0]?.node?.credentials;

	if (!nodeCredentials) return null;

	const credentialType = Object.keys(nodeCredentials)[0] ?? null;

	if (!credentialType) return null;

	const { id } = nodeCredentials[credentialType];

	if (!id) return null;

	return { credentialId: id, credentialType };
}

export const userInInstanceRanOutOfFreeAiCredits = (runData: IRun): boolean => {
	const credentials = extractLastExecutedNodeCredentialData(runData);

	if (!credentials) return false;

	if (credentials.credentialType !== OPEN_AI_API_CREDENTIAL_TYPE) return false;

	const { error } = runData.data.resultData;

	if (!isNodeApiError(error) || !error.messages[0]) return false;

	const rawErrorResponse = error.messages[0].replace(`${error.httpCode} -`, '');

	try {
		const errorResponse = jsonParse<{ error: { code: number; type: string } }>(rawErrorResponse);
		if (
			errorResponse?.error?.type === FREE_AI_CREDITS_ERROR_TYPE &&
			errorResponse.error.code === FREE_AI_CREDITS_USED_ALL_CREDITS_ERROR_CODE
		) {
			return true;
		}
	} catch {
		return false;
	}

	return false;
};

export type FromAICount = {
	aiNodeCount: number;
	aiToolCount: number;
	fromAIOverrideCount: number;
	fromAIExpressionCount: number;
};

export function resolveAIMetrics(nodes: INode[], nodeTypes: INodeTypes): FromAICount | {} {
	const resolvedNodes = nodes
		.map((x) => [x, nodeTypes.getByNameAndVersion(x.type, x.typeVersion)] as const)
		.filter((x) => !!x[1]?.description);

	const aiNodeCount = resolvedNodes.reduce(
		(acc, x) => acc + Number(x[1].description.codex?.categories?.includes('AI')),
		0,
	);

	if (aiNodeCount === 0) return {};

	let fromAIOverrideCount = 0;
	let fromAIExpressionCount = 0;

	const tools = resolvedNodes.filter((node) =>
		node[1].description.codex?.subcategories?.AI?.includes('Tools'),
	);

	for (const [node, _] of tools) {
		// FlatMap to support values in resourceLocators
		const values = Object.values(node.parameters).flatMap((param) => {
			if (param && typeof param === 'object' && 'value' in param) param = param.value;
			return typeof param === 'string' ? param : [];
		});

		// Note that we don't match the i in `fromAI` to support lower case i (though we miss fromai)
		const overrides = values.reduce(
			(acc, value) => acc + Number(value.startsWith(`={{ ${FROM_AI_AUTO_GENERATED_MARKER} $fromA`)),
			0,
		);

		fromAIOverrideCount += overrides;
		// check for = to avoid scanning lengthy text fields
		// this will re-count overrides
		fromAIExpressionCount +=
			values.reduce(
				(acc, value) => acc + Number(value[0] === '=' && value.includes('$fromA', 2)),
				0,
			) - overrides;
	}

	return {
		aiNodeCount,
		aiToolCount: tools.length,
		fromAIOverrideCount,
		fromAIExpressionCount,
	};
}

export type VectorStoreMetrics = {
	insertedIntoVectorStore: boolean;
	queriedDataFromVectorStore: boolean;
};

export function resolveVectorStoreMetrics(
	nodes: INode[],
	nodeTypes: INodeTypes,
	run: IRun,
): VectorStoreMetrics | {} {
	const resolvedNodes = nodes
		.map((x) => [x, nodeTypes.getByNameAndVersion(x.type, x.typeVersion)] as const)
		.filter((x) => !!x[1]?.description);

	const vectorStores = resolvedNodes.filter(
		(x) =>
			x[1].description.codex?.categories?.includes('AI') &&
			x[1].description.codex?.subcategories?.AI?.includes('Vector Stores'),
	);

	if (vectorStores.length === 0) return {};

	const runData = run?.data?.resultData?.runData;
	const succeededVectorStores = vectorStores.filter((x) =>
		runData?.[x[0].name]?.some((execution) => execution.executionStatus === 'success'),
	);

	const insertingVectorStores = succeededVectorStores.filter(
		(x) => x[0].parameters?.mode === 'insert',
	);
	const retrievingVectorStores = succeededVectorStores.filter((x) =>
		['retrieve-as-tool', 'retrieve', 'load'].find((y) => y === x[0].parameters?.mode),
	);

	return {
		insertedIntoVectorStore: insertingVectorStores.length > 0,
		queriedDataFromVectorStore: retrievingVectorStores.length > 0,
	};
}

type AgentNodeStructuredOutputErrorInfo = {
	output_parser_fail_reason?: string;
	model_name?: string;
	num_tools?: number;
};

/**
 * Extract additional debug information if the last executed node was an agent node
 */
export function extractLastExecutedNodeStructuredOutputErrorInfo(
	workflow: IWorkflowBase,
	nodeTypes: INodeTypes,
	runData: IRun,
): AgentNodeStructuredOutputErrorInfo {
	const info: AgentNodeStructuredOutputErrorInfo = {};

	if (runData?.data.resultData.error && runData.data.resultData.lastNodeExecuted) {
		const lastNode = getNodeTypeForName(workflow, runData.data.resultData.lastNodeExecuted);

		if (lastNode !== undefined) {
			if (lastNode.type === AGENT_LANGCHAIN_NODE_TYPE && lastNode.parameters.hasOutputParser) {
				// Add additional debug info for agent node structured output errors
				const agentOutputError = runData.data.resultData.runData[lastNode.name]?.[0]?.error;
				if (
					agentOutputError &&
					agentOutputError.message === "Model output doesn't fit required format"
				) {
					info.output_parser_fail_reason = agentOutputError.context
						?.outputParserFailReason as string;
				}

				if (workflow.connections) {
					// Count connected tools
					info.num_tools =
						Object.keys(workflow.connections).filter((node) =>
							workflow.connections[node]?.[NodeConnectionTypes.AiTool]?.[0]?.some(
								(connectedNode) => connectedNode.node === lastNode.name,
							),
						)?.length ?? 0;

					// Extract model name from the language model node if connected
					const languageModelNodeName = Object.keys(workflow.connections).find((node) =>
						workflow.connections[node]?.[NodeConnectionTypes.AiLanguageModel]?.[0]?.some(
							(connectedNode) => connectedNode.node === lastNode.name,
						),
					);
					if (languageModelNodeName) {
						const languageModelNode = getNodeTypeForName(workflow, languageModelNodeName);
						if (languageModelNode) {
							const nodeType = nodeTypes.getByNameAndVersion(
								languageModelNode.type,
								languageModelNode.typeVersion,
							);

							if (nodeType) {
								const nodeParameters = getNodeParameters(
									nodeType.description.properties,
									languageModelNode.parameters,
									true,
									false,
									languageModelNode,
									nodeType.description,
								);

								const modelNameKeys = ['model', 'modelName'] as const;
								for (const key of modelNameKeys) {
									const resolved = resolveParameterValue(nodeParameters?.[key]);
									if (resolved) {
										info.model_name = resolved;
										break;
									}
								}
							}
						}
					}
				}
			}
		}
	}

	return info;
}

export type NodeRole = 'trigger' | 'terminal' | 'internal';

/**
 * Determines the role of a node in a workflow based on its connections.
 *
 * @param nodeName - The name of the node to check
 * @param connections - The workflow connections (connectionsBySourceNode format)
 * @param nodeTypes - The node types registry
 * @param nodes - The workflow nodes
 * @returns The role of the node:
 *   - 'trigger': Has no incoming main connections and is not a subnode
 *   - 'terminal': Has no outgoing connections
 *   - 'internal': Has both incoming and outgoing connections, or is a subnode
 */
export function getNodeRole(
	nodeName: string,
	connections: IConnections,
	nodeTypes: INodeTypes,
	nodes: INode[],
): NodeRole {
	// partial executions of tools get a special name
	if (nodeName === 'PartialExecutionToolExecutor') {
		return 'internal';
	}

	// Check if node is a subnode based on its type description
	const node = nodes.find((n) => n.name === nodeName);
	const nodeTypeDescription = node
		? (nodeTypes.getByNameAndVersion(node.type, node.typeVersion)?.description ?? null)
		: null;
	const isSubnode = isSubNodeType(nodeTypeDescription);

	// Subnodes are always internal (they connect via AI connection types, not main)
	if (isSubnode) {
		return 'internal';
	}

	const hasOutgoingConnections = hasOutgoing(nodeName, connections);
	const hasIncomingMainConnections = hasIncomingMain(nodeName, connections);

	// A trigger has no incoming main connections
	if (!hasIncomingMainConnections) {
		return 'trigger';
	}

	// A terminal node has no outgoing connections
	if (!hasOutgoingConnections) {
		return 'terminal';
	}

	// Otherwise it's internal
	return 'internal';
}

function hasOutgoing(nodeName: string, connections: IConnections): boolean {
	const mainConnections = connections[nodeName]?.[NodeConnectionTypes.Main];
	if (!mainConnections) {
		return false;
	}

	for (const outputIndex of mainConnections) {
		if (outputIndex && outputIndex.length > 0) {
			return true;
		}
	}

	return false;
}

function hasIncomingMain(nodeName: string, connections: IConnections): boolean {
	// Check all source nodes to see if any connect to this node via main connection
	for (const sourceNode of Object.keys(connections)) {
		const sourceConnections = connections[sourceNode];
		const mainConnections = sourceConnections?.[NodeConnectionTypes.Main];

		if (!mainConnections) continue;

		for (const outputIndex of mainConnections) {
			if (!outputIndex) continue;

			for (const conn of outputIndex) {
				if (conn.node === nodeName) {
					return true;
				}
			}
		}
	}

	return false;
}
