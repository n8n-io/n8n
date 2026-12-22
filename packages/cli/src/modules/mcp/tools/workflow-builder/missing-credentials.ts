import { UserError } from '@n8n/errors';
import type { INode, INodeTypeDescription, INodeTypes } from 'n8n-workflow';
import { NodeHelpers, resolveSupportedCredentialActivation } from 'n8n-workflow';
import z from 'zod';

/** What the credential setup flow must know about a credential type. */
export type CredentialSetupInfo = {
	/** Label that the user knows, for example "Google Calendar OAuth2 API". */
	getDisplayName: (credentialType: string) => string;
	/** True when this instance supplies the OAuth app, so the user only signs in. */
	isOneClick: (credentialType: string) => boolean;
};

export const missingCredentialSchema = z.object({
	credentialType: z.string().describe('The credential type, for example "slackOAuth2Api"'),
	displayName: z.string().describe('The name to show to the user'),
	nodeNames: z.array(z.string()).describe('The nodes that need this credential'),
	oneClick: z.boolean().describe('True when the user only has to sign in, with no keys to paste'),
});

export type MissingCredential = z.infer<typeof missingCredentialSchema>;

function getDescription(node: INode, nodeTypes: INodeTypes): INodeTypeDescription | null {
	try {
		return nodeTypes.getByNameAndVersion(node.type, node.typeVersion).description;
	} catch (error) {
		// An unknown node type cannot tell which credentials it needs.
		if (!(error instanceof UserError)) throw error;
		return null;
	}
}

/** Lists the credentials that enabled nodes need and do not have, one entry for each type. */
export function findMissingCredentials(
	nodes: INode[],
	nodeTypes: INodeTypes,
	info: CredentialSetupInfo,
): MissingCredential[] {
	const nodeNamesByType = new Map<string, string[]>();

	for (const node of nodes) {
		if (node.disabled) continue;
		const description = getDescription(node, nodeTypes);
		const optionalTypes = new Set(
			description?.credentials?.filter((c) => c.required === false).map((c) => c.name),
		);
		const activeTypes = NodeHelpers.getActiveCredentialTypes(node, description);
		for (const credentialType of activeTypes ?? []) {
			if (optionalTypes.has(credentialType)) continue;
			const assigned = node.credentials?.[credentialType];
			if (assigned?.id || assigned?.__aiGatewayManaged) continue;
			nodeNamesByType.set(credentialType, [
				...(nodeNamesByType.get(credentialType) ?? []),
				node.name,
			]);
		}
	}

	return [...nodeNamesByType].map(([credentialType, nodeNames]) => ({
		credentialType,
		displayName: info.getDisplayName(credentialType),
		nodeNames,
		oneClick: info.isOneClick(credentialType),
	}));
}

/**
 * Switches a node without a credential to its one-click OAuth method, when it has one. For
 * example, Slack defaults to a bot token, which the user must create by hand.
 *
 * A method other than the default is a choice, so it does not change. The default is not a
 * choice, because AI clients often write default values into the workflow code.
 */
export function preferOneClickAuthentication(
	nodes: INode[],
	nodeTypes: INodeTypes,
	info: CredentialSetupInfo,
): void {
	for (const { credentialType, nodeNames } of findMissingCredentials(nodes, nodeTypes, info)) {
		if (info.isOneClick(credentialType)) continue;

		for (const node of nodes.filter(({ name }) => nodeNames.includes(name))) {
			const description = getDescription(node, nodeTypes);
			if (!description) continue;

			const parameters =
				NodeHelpers.getNodeParameters(
					description.properties,
					node.parameters,
					true,
					false,
					node,
					description,
				) ?? node.parameters;
			const activation = resolveSupportedCredentialActivation(
				description,
				{ typeVersion: node.typeVersion, parameters },
				info.isOneClick,
			);
			if (!activation) continue;

			const methodNames = Object.keys(activation.parameters);
			const defaults = NodeHelpers.getNodeParameters(
				description.properties,
				Object.fromEntries(
					Object.entries(node.parameters).filter(([name]) => !methodNames.includes(name)),
				),
				true,
				false,
				node,
				description,
			);
			const isChosenByCode = methodNames.some(
				(name) => node.parameters[name] !== undefined && node.parameters[name] !== defaults?.[name],
			);
			if (!isChosenByCode) node.parameters = { ...node.parameters, ...activation.parameters };
		}
	}
}
