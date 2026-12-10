import type { ModelConfig } from '@n8n/agents';
import { splitModelId } from '@n8n/ai-utilities/agent-config';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import {
	NodeHelpers,
	type INodeCredentialDescription,
	type INodeParameters,
	type INodeProperties,
	type INodeType,
} from 'n8n-workflow';

import { CredentialTypes } from '@/credential-types';
import { suppliesLanguageModel } from '@/node-execution/supplies-language-model';
import { NodeTypes } from '@/node-types';

/**
 * The provider of a model that an installed chat model node supplies, such as
 * `community/mistral-small-4`. The credential of the agent selects the node, so
 * the agent config needs no field for it.
 */
export const CHAT_MODEL_NODE_PROVIDER = 'community';

/** The parameter names that chat model nodes use for the model. */
const MODEL_PARAMETER_NAMES = ['model', 'modelName'];

interface ChatModelNode {
	name: string;
	nodeType: INodeType;
	version: number;
	defaults: INodeParameters;
	isShown: (parameter: INodeProperties | INodeCredentialDescription) => boolean;
}

// Stryker disable BlockStatement: an empty catch block also returns undefined
function installedNode(name: string): INodeType | undefined {
	try {
		return Container.get(NodeTypes).getByNameAndVersion(name);
	} catch {
		// A credential can list a node that is not installed.
		return undefined;
	}
}
// Stryker restore BlockStatement

function toChatModelNode(name: string, credentialType: string): ChatModelNode | undefined {
	const nodeType = installedNode(name);
	if (!nodeType || !suppliesLanguageModel(nodeType)) return undefined;
	const { description } = nodeType;
	const version = Math.max(...[description.version].flat());
	const node = { typeVersion: version };
	const defaults =
		NodeHelpers.getNodeParameters(description.properties, {}, true, false, node, description) ?? {};
	const isShown = (parameter: INodeProperties | INodeCredentialDescription) =>
		NodeHelpers.displayParameter(defaults, parameter, node, description, defaults);
	// The agent gives the node only its own credential.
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

/** The parameter that selects the model in the node, in the shape that the node reads. */
function modelParameter({ nodeType, isShown }: ChatModelNode, model: string): INodeParameters {
	const property = nodeType.description.properties.find(
		(candidate) => MODEL_PARAMETER_NAMES.includes(candidate.name) && isShown(candidate),
	);
	if (!property) return {};
	if (property.type !== 'resourceLocator') return { [property.name]: model };
	// Stryker disable next-line LogicalOperator,ArrayDeclaration: a resource locator always declares its modes
	const modeNames = (property.modes ?? []).map(({ name }) => name);
	const mode = modeNames.includes('id') ? 'id' : modeNames[0];
	return { [property.name]: { __rl: true, mode, value: model } };
}

/** The name of the installed chat model node that runs with this credential type. */
export function findChatModelNodeType(credentialType: string): string | undefined {
	return findChatModelNode(credentialType)?.name;
}

/**
 * Builds the model of an agent from the chat model node that reads the agent's
 * credential. The node runs with its default parameters and the model of the
 * agent, and must supply an OpenAI-compatible config through `supplyModel`.
 */
export async function buildChatModelNodeModel({
	projectId,
	credential,
	model,
}: {
	projectId: string;
	credential: { id: string; name: string; type: string };
	model: string;
}): Promise<ModelConfig> {
	const found = findChatModelNode(credential.type);
	if (!found) {
		throw new UserError(
			`No installed chat model node runs with the credential type "${credential.type}"`,
		);
	}
	const nodeParameters = {
		...found.defaults,
		...modelParameter(found, splitModelId(model).model),
	};

	// Loaded here, because only a `community/` model needs the node runtime.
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
		},
		async (response, { egressFilter, assertAllowedUrl, assertAllowedRequestUrl }) => {
			const options = getSuppliedModelOptions(response);
			if (!options || !isOpenAiModel(options)) {
				throw new UserError(
					`The node "${found.name}" does not supply an OpenAI-compatible model that the agent can run`,
				);
			}
			// The node sends its credential to this URL, so the credential must allow it.
			assertAllowedUrl(options.baseUrl);
			return await createOpenAiConfigModel(options, egressFilter, {
				id: model,
				assertAllowedUrl: assertAllowedRequestUrl,
			});
		},
	);
}
