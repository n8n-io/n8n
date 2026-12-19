import {
	AGENT_NODE_TYPE,
	AI_CODE_TOOL_LANGCHAIN_NODE_TYPE,
	AI_MCP_TOOL_NODE_TYPE,
	HTTP_REQUEST_NODE_TYPE,
	WIKIPEDIA_TOOL_NODE_TYPE,
} from '@/app/constants';
import type { INodeUi } from '@/Interface';
import type { NodeTypeProvider } from '@/app/utils/nodeTypes/nodeTypeTransforms';
import type {
	INodeCredentialDescription,
	INodeCredentials,
	FromAIArgument,
	INodePropertyOptions,
} from 'n8n-workflow';
import {
	isHitlToolType,
	isNodeParameters,
	NodeHelpers,
	normalizeNodeShape,
	traverseNodeParameters,
} from 'n8n-workflow';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import {
	getCredentialOnlyNodeCredentialType,
	isCredentialOnlyNodeType,
} from '@/app/utils/credentialOnlyNodes';
import {
	getInactiveCredentials,
	usesParameterSelectedCredentials,
} from '@/app/utils/nodeTypesUtils';
import { useEnvFeatureFlag } from '@/features/shared/envFeatureFlag/useEnvFeatureFlag';

/**
 * Assigns a freshly generated id to the given node and returns it.
 *
 * Pure with respect to application state: it touches only its argument — it
 * must not access stores or `inject()`, because the workflow document store
 * wires it into `useWorkflowDocumentNodes` and may itself be constructed
 * outside component setup (e.g. from `useWorkflowDiff`'s watch effects).
 */
export function assignNodeId(node: INodeUi): string {
	const id = window.crypto.randomUUID();
	node.id = id;
	return id;
}

export function remapToolAvailabilitySources(
	nodes: Array<Pick<INodeUi, 'type'> & Partial<Pick<INodeUi, 'parameters'>>>,
	nodeIdMap: ReadonlyMap<string, string>,
): void {
	for (const node of nodes) {
		if (node.type !== AGENT_NODE_TYPE) continue;
		const availability: unknown = node.parameters?.toolAvailability;
		if (
			!isNodeParameters(availability) ||
			!Array.isArray(availability.rules) ||
			!availability.rules.every(isNodeParameters)
		)
			continue;

		node.parameters = {
			...node.parameters,
			toolAvailability: {
				...availability,
				rules: availability.rules.map((rule) => {
					if (typeof rule.sourceNodeId !== 'string') return rule;
					return {
						...rule,
						// Keep uncopied sources so the Agent can report disconnected rules.
						sourceNodeId: nodeIdMap.get(rule.sourceNodeId) ?? rule.sourceNodeId,
					};
				}),
			},
		};
	}
}

/**
 * Returns the credentials that are displayable for the given node.
 */
export function getNodeTypeDisplayableCredentials(
	nodeTypeProvider: NodeTypeProvider,
	node: Pick<INodeUi, 'parameters' | 'type' | 'typeVersion'>,
): INodeCredentialDescription[] {
	const nodeType = nodeTypeProvider.getNodeType(node.type, node.typeVersion);
	if (!nodeType?.credentials) {
		return [];
	}

	const nodeTypeCreds = nodeType.credentials;

	// We must populate the node's parameters with the default values
	// before we can check which credentials are available, because
	// credentials can have conditional requirements that depend on
	// node parameters.
	const nodeParameters =
		NodeHelpers.getNodeParameters(
			nodeType.properties,
			node.parameters,
			true,
			false,
			node,
			nodeType,
		) ?? node.parameters;

	const displayableCredentials = nodeTypeCreds.filter((credentialTypeDescription) => {
		return NodeHelpers.displayParameter(nodeParameters, credentialTypeDescription, node, nodeType);
	});

	return displayableCredentials;
}

/**
 * Checks if the given node has credentials that can be filled.
 */
export function doesNodeHaveCredentialsToFill(
	nodeTypeProvider: NodeTypeProvider,
	node: Pick<INodeUi, 'parameters' | 'type' | 'typeVersion'>,
): boolean {
	const requiredCredentials = getNodeTypeDisplayableCredentials(nodeTypeProvider, node);

	return requiredCredentials.length > 0;
}

/**
 * Does node has the given credential filled
 *
 * @param credentialName E.g. "telegramApi"
 */
export function hasNodeCredentialFilled(
	node: Pick<INodeUi, 'credentials'>,
	credentialName: string,
): boolean {
	if (!node.credentials) {
		return false;
	}

	return !!node.credentials[credentialName];
}

/**
 * Checks if the given node has all credentials filled.
 */
export function doesNodeHaveAllCredentialsFilled(
	nodeTypeProvider: NodeTypeProvider,
	node: Pick<INodeUi, 'parameters' | 'type' | 'typeVersion' | 'credentials'>,
): boolean {
	const requiredCredentials = getNodeTypeDisplayableCredentials(nodeTypeProvider, node);

	return requiredCredentials.every((cred) => hasNodeCredentialFilled(node, cred.name));
}

export const TOOL_NODE_TYPES_NEED_INPUT = [
	WIKIPEDIA_TOOL_NODE_TYPE,
	AI_MCP_TOOL_NODE_TYPE,
	AI_CODE_TOOL_LANGCHAIN_NODE_TYPE,
];
/**
 * Checks if the given node needs agentInput
 */
export function needsAgentInput(node: Pick<INodeUi, 'parameters' | 'type'>) {
	const collectedArgs: FromAIArgument[] = [];
	traverseNodeParameters(node.parameters, collectedArgs);
	return (
		collectedArgs.length > 0 ||
		TOOL_NODE_TYPES_NEED_INPUT.includes(node.type) ||
		(node.type.includes('vectorStore') && node.parameters?.mode === 'retrieve-as-tool') ||
		isHitlToolType(node.type)
	);
}

/**
 * Filters out options that should not be displayed
 */
export function getParameterDisplayableOptions(
	options: INodePropertyOptions[],
	node: INodeUi | null,
): INodePropertyOptions[] {
	if (!node) return options;

	const nodeType = node?.type ? useNodeTypesStore().getNodeType(node.type, node.typeVersion) : null;

	if (!nodeType || !Array.isArray(nodeType.properties)) return options;

	const { check: envFeatureFlag } = useEnvFeatureFlag();

	const nodeParameters =
		NodeHelpers.getNodeParameters(
			nodeType.properties,
			node.parameters,
			true,
			false,
			node,
			nodeType,
		) ?? node.parameters;

	return options.filter((option) => {
		// Options gated behind an env feature flag are hidden until the flag is enabled.
		if (option.envFeatureFlag && !envFeatureFlag.value(option.envFeatureFlag)) {
			return false;
		}

		if (!option.displayOptions && !option.disabledOptions) return true;

		return NodeHelpers.displayParameter(
			nodeParameters,
			option,
			node,
			nodeType,
			undefined,
			'displayOptions',
		);
	});
}

/**
 * Serializes a node for persistence: strips transient UI state, resolves
 * default parameters via the node type definition, and retains only the
 * credentials that are currently displayable.
 */
export function serializeNode(nodeTypeProvider: NodeTypeProvider, node: INodeUi): INodeUi {
	node = normalizeNodeShape(node);

	const skipKeys = [
		'color',
		'continueOnFail',
		'credentials',
		'disabled',
		'issues',
		'onError',
		'notes',
		'parameters',
		'status',
	];

	// @ts-expect-error populated field-by-field below
	const nodeData: INodeUi = {
		parameters: {},
	};

	for (const key in node) {
		if (key.charAt(0) !== '_' && skipKeys.indexOf(key) === -1) {
			// @ts-expect-error dynamic key copy
			nodeData[key] = node[key];
		}
	}

	// Get the data of the node type that we can get the default values
	// TODO: Later also has to care about the node-type-version as defaults could be different
	const nodeType = nodeTypeProvider.getNodeType(node.type, node.typeVersion);
	const nodeParametersInput = node.parameters ?? {};

	if (nodeType !== null) {
		const isCredentialOnly = isCredentialOnlyNodeType(nodeType.name);

		if (isCredentialOnly) {
			nodeData.type = HTTP_REQUEST_NODE_TYPE;
			nodeData.extendsCredential = getCredentialOnlyNodeCredentialType(nodeType.name);
		}

		// Node-Type is known so we can save the parameters correctly
		const nodeParameters = NodeHelpers.getNodeParameters(
			nodeType.properties,
			nodeParametersInput,
			isCredentialOnly,
			false,
			node,
			nodeType,
		);
		nodeData.parameters = nodeParameters !== null ? nodeParameters : {};

		// Add the node credentials if there are some set and if they should be displayed
		if (
			node.credentials !== undefined &&
			node.credentials !== null &&
			nodeType.credentials !== undefined
		) {
			const saveCredentials: INodeCredentials = {};
			// Nodes that select their credential type through parameters (e.g. HTTP
			// Request's nodeCredentialType / genericAuthType) don't declare those types
			// in the node type description, so the display check below can't see them.
			// Drop the ones the current configuration no longer uses instead, sharing the
			// rule with the credential picker so both agree on what survives a save.
			const parameterSelected = usesParameterSelectedCredentials(node);
			const removableCredentialTypes = parameterSelected
				? new Set(getInactiveCredentials(node, nodeType))
				: new Set<string>();
			for (const nodeCredentialTypeName of Object.keys(node.credentials)) {
				if (parameterSelected) {
					if (!removableCredentialTypes.has(nodeCredentialTypeName)) {
						saveCredentials[nodeCredentialTypeName] = node.credentials[nodeCredentialTypeName];
					}
					continue;
				}

				const credentialTypeDescription = nodeType.credentials
					// filter out credentials with same name in different node versions
					.filter((c) =>
						NodeHelpers.displayParameterPath(nodeParametersInput, c, '', node, nodeType),
					)
					.find((c) => c.name === nodeCredentialTypeName);

				if (credentialTypeDescription === undefined) {
					// Credential type is not know so do not save
					continue;
				}

				if (
					!NodeHelpers.displayParameterPath(
						nodeParametersInput,
						credentialTypeDescription,
						'',
						node,
						nodeType,
					)
				) {
					// Credential should not be displayed so do also not save
					continue;
				}

				saveCredentials[nodeCredentialTypeName] = node.credentials[nodeCredentialTypeName];
			}

			// Set credential property only if it has content
			if (Object.keys(saveCredentials).length !== 0) {
				nodeData.credentials = saveCredentials;
			}
		}
	} else {
		// Node-Type is not known so save the data as it is (omit nulls)
		if (node.credentials !== undefined && node.credentials !== null) {
			nodeData.credentials = node.credentials;
		}
		nodeData.parameters = nodeParametersInput;
		if (nodeData.color !== undefined) {
			nodeData.color = node.color;
		}
	}

	// Save the disabled property, continueOnFail and onError only when is set
	if (node.disabled === true) {
		nodeData.disabled = true;
	}
	if (node.continueOnFail === true) {
		nodeData.continueOnFail = true;
	}
	if (node.onError !== undefined && node.onError !== null && node.onError !== 'stopWorkflow') {
		nodeData.onError = node.onError;
	}
	// Save the notes only if when they contain data
	if (node.notes !== undefined && node.notes !== null && node.notes !== '') {
		nodeData.notes = node.notes;
	}

	return nodeData;
}
