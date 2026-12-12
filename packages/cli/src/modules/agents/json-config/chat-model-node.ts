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

/** The credential of the agent selects the node, so the agent config needs no field for it. */
export const CHAT_MODEL_NODE_PROVIDER = 'community';

const MODEL_PARAMETER_NAMES = ['model', 'modelName'];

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

function modelParameter({ nodeType, isShown }: ChatModelNode, model: string): INodeParameters {
	const property = nodeType.description.properties.find(
		(candidate) => MODEL_PARAMETER_NAMES.includes(candidate.name) && isShown(candidate),
	);
	if (!property) return {};
	if (property.type !== 'resourceLocator') return { [property.name]: model };
	const modeNames = (property.modes ?? []).map(({ name }) => name);
	const mode = modeNames.includes('id') ? 'id' : modeNames[0];
	return { [property.name]: { __rl: true, mode, value: model } };
}

export function findChatModelNodeType(credentialType: string): string | undefined {
	return findChatModelNode(credentialType)?.name;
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
		throw new UserError(
			`No installed chat model node runs with the credential type "${credential.type}"`,
		);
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
			});
		},
	);
}
