import type { ModelConfig } from '@n8n/agents';
import { getSuppliedModelOptions, isOpenAiModel } from '@n8n/ai-utilities';
import { splitModelId } from '@n8n/ai-utilities/agent-config';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { NodeHelpers, type INodeType } from 'n8n-workflow';

import { CredentialTypes } from '@/credential-types';
import { EphemeralNodeExecutor } from '@/node-execution';
import { suppliesLanguageModel } from '@/node-execution/supplies-language-model';
import { NodeTypes } from '@/node-types';

/**
 * The provider of a model that an installed chat model node supplies, such as
 * `community/mistral-small-4`. The credential of the agent selects the node, so
 * the agent config needs no field for it.
 */
export const CHAT_MODEL_NODE_PROVIDER = 'community';

// Stryker disable BlockStatement: an empty catch block also returns undefined
function latestChatModelNode(name: string): INodeType | undefined {
	try {
		const nodeType = Container.get(NodeTypes).getByNameAndVersion(name);
		return suppliesLanguageModel(nodeType) ? nodeType : undefined;
	} catch {
		// A credential can list a node that is not installed.
		return undefined;
	}
}
// Stryker restore BlockStatement

function findChatModelNode(credentialType: string) {
	for (const name of Container.get(CredentialTypes).getSupportedNodes(credentialType)) {
		const nodeType = latestChatModelNode(name);
		if (nodeType) return { name, nodeType };
	}
	return undefined;
}

/** The name of the installed chat model node that reads this credential type. */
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
			`No installed chat model node uses the credential type "${credential.type}"`,
		);
	}
	const { name: nodeTypeName, nodeType } = found;
	const { description } = nodeType;
	const nodeTypeVersion = Math.max(...[description.version].flat());
	const nodeParameters =
		NodeHelpers.getNodeParameters(
			description.properties,
			{ model: splitModelId(model).model },
			true,
			false,
			{ typeVersion: nodeTypeVersion },
			description,
		) ?? {};

	const { createOpenAiConfigModel } = await import('@n8n/agents');
	return await Container.get(EphemeralNodeExecutor).supplyLanguageModel(
		{
			projectId,
			nodeType: nodeTypeName,
			nodeTypeVersion,
			nodeParameters,
			credentials: { [credential.type]: { id: credential.id, name: credential.name } },
		},
		async (response, { egressFilter, assertAllowedUrl, assertAllowedRequestUrl }) => {
			const options = getSuppliedModelOptions(response);
			if (!options || !isOpenAiModel(options)) {
				throw new UserError(
					`The node "${nodeTypeName}" does not supply an OpenAI-compatible model that the agent can run`,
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
