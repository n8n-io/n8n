import type { ModelConfig } from '@n8n/agents';
import {
	CHAT_MODEL_NODE_PROVIDER,
	isAgentModelString,
	type AgentChatModelNode,
} from '@n8n/api-types';
import { splitModelId } from '@n8n/ai-utilities/agent-config';
import { Container } from '@n8n/di';
import { UnexpectedError, UserError } from '@n8n/errors';
import { CUSTOM_NODES_PACKAGE_NAME } from 'n8n-core';
import {
	NodeHelpers,
	isCommunityPackageName,
	isINodePropertyOptions,
	type INodeCredentialDescription,
	type INodeParameters,
	type INodeProperties,
	type INodePropertyOptions,
	type INodeType,
} from 'n8n-workflow';

import { CredentialTypes } from '@/credential-types';
import { suppliesLanguageModel } from '@/node-execution/supplies-language-model';
import { NodeTypes } from '@/node-types';

import type { ModelChoice } from '../builder/model-lookup.types';

/** The credential of the agent selects the node, so the agent config needs no field for it. */
export { CHAT_MODEL_NODE_PROVIDER };

const MODEL_PARAMETER_NAMES = ['model', 'modelName'];

/**
 * Only nodes that the user installed: community packages and custom extensions. Built-in chat
 * model nodes supply LangChain models only, and the built-in providers already cover them.
 *
 * @param nodeName The node type name, `<package>.<node>`. For example:
 *   `n8n-nodes-acme.acmeChatModel` and `@acme/n8n-nodes-ai.acmeChatModel` (community packages),
 *   `CUSTOM.acmeChatModel` (custom extension). Not `@n8n/n8n-nodes-langchain.lmChatOpenAi`.
 */
function isInstalledByUser(nodeName: string) {
	const packageName = nodeName.slice(0, nodeName.lastIndexOf('.'));
	return packageName === CUSTOM_NODES_PACKAGE_NAME || isCommunityPackageName(packageName);
}

interface ChatModelNode {
	name: string;
	nodeType: INodeType;
	version: number;
	defaults: INodeParameters;
	isShown: (parameter: INodeProperties | INodeCredentialDescription) => boolean;
}

function installedNode(name: string): INodeType | undefined {
	try {
		return Container.get(NodeTypes).getByNameAndVersion(name);
	} catch {
		return undefined;
	}
}

/**
 * The agent stores no node parameters, so the node runs in its latest version
 * with the defaults that this version shows. The agent can give the node only
 * its own credential, so a node that needs a second one cannot run.
 */
function toChatModelNode(name: string, credentialType: string): ChatModelNode | undefined {
	if (!isInstalledByUser(name)) return undefined;
	const nodeType = installedNode(name);
	if (!nodeType || !suppliesLanguageModel(nodeType)) return undefined;
	const { description } = nodeType;
	const version = Math.max(...[description.version].flat());
	const node = { typeVersion: version };
	const defaults =
		NodeHelpers.getNodeParameters(description.properties, {}, true, false, node, description) ?? {};
	const isShown = (parameter: INodeProperties | INodeCredentialDescription) =>
		NodeHelpers.displayParameter(defaults, parameter, node, description, defaults);
	const needsOtherCredential = description.credentials?.some(
		(slot) => slot.required === true && slot.name !== credentialType && isShown(slot),
	);
	return needsOtherCredential ? undefined : { name, nodeType, version, defaults, isShown };
}

function findChatModelNode(credentialType: string) {
	for (const name of Container.get(CredentialTypes).getSupportedNodes(credentialType)) {
		const found = toChatModelNode(name, credentialType);
		if (found) return found;
	}
	return undefined;
}

function modelProperty({ nodeType, isShown }: ChatModelNode) {
	return nodeType.description.properties.find(
		(candidate) => MODEL_PARAMETER_NAMES.includes(candidate.name) && isShown(candidate),
	);
}

function modelParameter(found: ChatModelNode, model: string): INodeParameters {
	const property = modelProperty(found);
	if (!property) return {};
	if (property.type !== 'resourceLocator') return { [property.name]: model };
	const modeNames = (property.modes ?? []).map(({ name }) => name);
	const mode = modeNames.includes('id') ? 'id' : modeNames[0];
	return { [property.name]: { __rl: true, mode, value: model } };
}

/** The node of the credential was uninstalled, or the agent came from an instance that has it. */
function notInstalledError(credential: { name: string }) {
	return new UserError(
		`No installed node runs with the credential "${credential.name}". Install the community node of this credential, or select another model.`,
	);
}

export function findChatModelNodeType(credentialType: string): string | undefined {
	return findChatModelNode(credentialType)?.name;
}

/** Each credential type selects one node, so the list shows the nodes that an agent model can run. */
export function listChatModelNodes(): AgentChatModelNode[] {
	const credentialTypes = Container.get(CredentialTypes);
	const nodes = new Map<string, AgentChatModelNode>();
	for (const credentialType of Object.keys(credentialTypes.getKnownTypes())) {
		const found = findChatModelNode(credentialType);
		if (!found) continue;
		const entry = nodes.get(found.name) ?? {
			nodeType: found.name,
			displayName: found.nodeType.description.displayName,
			credentialTypes: [],
		};
		entry.credentialTypes.push(credentialType);
		nodes.set(found.name, entry);
	}
	return [...nodes.values()];
}

/** An agent saves the model as `community/<id>`, so an id that fails this check cannot be picked. */
function toModelChoices(options: INodePropertyOptions[]): ModelChoice[] {
	return options
		.map(({ name, value }) => ({ name, value: String(value) }))
		.filter(({ value }) => isAgentModelString(`${CHAT_MODEL_NODE_PROVIDER}/${value}`));
}

type ModelListSource =
	| { kind: 'none' }
	| { kind: 'fixed'; options: INodePropertyOptions[] }
	| { kind: 'searchList'; method: string; path: string }
	| { kind: 'loadOptionsMethod'; method: string; path: string }
	// A declarative node describes the request that fills its dropdown.
	| { kind: 'loadOptionsRouting'; path: string };

/** How the node editor fills the dropdown of the model field. */
function modelListSource(property: INodeProperties | undefined): ModelListSource {
	if (!property) return { kind: 'none' };
	const path = `parameters.${property.name}`;
	const searchListMethod =
		property.type === 'resourceLocator'
			? property.modes?.find((mode) => mode.type === 'list')?.typeOptions?.searchListMethod
			: undefined;
	const optionsTypeOptions = property.type === 'options' ? property.typeOptions : undefined;
	const loadOptionsMethod = optionsTypeOptions?.loadOptionsMethod;
	const hasLoadOptionsRouting = optionsTypeOptions?.loadOptions?.routing !== undefined;
	switch (true) {
		case searchListMethod !== undefined:
			return { kind: 'searchList', method: searchListMethod, path };
		case loadOptionsMethod !== undefined:
			return { kind: 'loadOptionsMethod', method: loadOptionsMethod, path };
		case hasLoadOptionsRouting:
			return { kind: 'loadOptionsRouting', path };
		case property.type === 'options':
			return { kind: 'fixed', options: (property.options ?? []).filter(isINodePropertyOptions) };
		default:
			return { kind: 'none' };
	}
}

/**
 * Lists the models that the model field of the node offers, the same way the node editor
 * fills its dropdown. Only the first page of a searchable list is read.
 */
export async function listChatModelNodeModels({
	userId,
	projectId,
	credential,
}: {
	userId: string;
	projectId: string;
	credential: { id: string; name: string; type: string };
}): Promise<ModelChoice[]> {
	const found = findChatModelNode(credential.type);
	if (!found) {
		throw notInstalledError(credential);
	}
	const source = modelListSource(modelProperty(found));
	if (source.kind === 'none') return [];
	if (source.kind === 'fixed') return toModelChoices(source.options);

	const [{ DynamicNodeParametersService }, { getBase }] = await Promise.all([
		import('@/services/dynamic-node-parameters.service.js'),
		import('@/workflow-execute-additional-data.js'),
	]);
	const service = Container.get(DynamicNodeParametersService);
	const additionalData = await getBase({
		userId,
		projectId,
		currentNodeParameters: found.defaults,
	});
	const node = { name: found.name, version: found.version };
	const credentials = { [credential.type]: { id: credential.id, name: credential.name } };
	switch (source.kind) {
		case 'searchList': {
			const { results } = await service.getResourceLocatorResults(
				source.method,
				source.path,
				additionalData,
				node,
				found.defaults,
				credentials,
			);
			return toModelChoices(results);
		}
		case 'loadOptionsMethod':
			return toModelChoices(
				await service.getOptionsViaMethodName(
					source.method,
					source.path,
					additionalData,
					node,
					found.defaults,
					credentials,
				),
			);
		case 'loadOptionsRouting':
			return toModelChoices(
				await service.getOptionsViaLoadOptionsByPath(
					source.path,
					additionalData,
					node,
					found.defaults,
					credentials,
				),
			);
		default: {
			const unhandled: never = source;
			throw new UnexpectedError(`Unhandled model list source: ${JSON.stringify(unhandled)}`);
		}
	}
}

export async function buildChatModelNodeModel({
	projectId,
	credential,
	model,
	actingUserId,
}: {
	projectId: string;
	credential: { id: string; name: string; type: string };
	model: string;
	actingUserId?: string;
}): Promise<ModelConfig> {
	const found = findChatModelNode(credential.type);
	if (!found) {
		throw notInstalledError(credential);
	}
	const nodeParameters = {
		...found.defaults,
		...modelParameter(found, splitModelId(model).model),
	};

	const [{ createOpenAiConfigModel }, { getSuppliedModelOptions, isOpenAiModel }, executor] =
		await Promise.all([
			import('@n8n/agents'),
			import('@n8n/ai-utilities'),
			import('@/node-execution/ephemeral-node-executor.js'),
		]);
	return await Container.get(executor.EphemeralNodeExecutor).supplyLanguageModel(
		{
			projectId,
			nodeType: found.name,
			nodeTypeVersion: found.version,
			nodeParameters,
			credentials: { [credential.type]: { id: credential.id, name: credential.name } },
			...(actingUserId !== undefined ? { actingUserId } : {}),
		},
		async (response, { egressFilter, assertAllowedUrl, assertAllowedRequestUrl }) => {
			const options = getSuppliedModelOptions(response);
			if (!options || !isOpenAiModel(options)) {
				throw new UserError(
					`The node "${found.name}" does not supply an OpenAI-compatible model that the agent can run`,
				);
			}
			assertAllowedUrl(options.baseUrl);
			return await createOpenAiConfigModel(options, egressFilter, {
				id: model,
				assertAllowedUrl: assertAllowedRequestUrl,
				modelUsageCredential: { id: credential.id },
			});
		},
	);
}
