import { UserError } from '@n8n/errors';
import type { INode, INodeTypeDescription, INodeTypes } from 'n8n-workflow';
import {
	getCredentialActivationParameters,
	NodeHelpers,
	resolveSupportedCredentialActivation,
} from 'n8n-workflow';
import z from 'zod';

import { HTTP_NODE_TYPES } from '@/services/ai-gateway-eligibility';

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

/**
 * The n8n page where the user connects the accounts of a workflow. The page compares the user ID
 * with the signed-in user, so that a second n8n account in the browser does not connect its own
 * accounts by mistake.
 */
export function getConnectUrl(baseUrl: string, workflowId: string, userId: string): string {
	return `${baseUrl}/connect/${encodeURIComponent(workflowId)}?user=${encodeURIComponent(userId)}`;
}

function getDescription(node: INode, nodeTypes: INodeTypes): INodeTypeDescription | null {
	try {
		return nodeTypes.getByNameAndVersion(node.type, node.typeVersion).description;
	} catch (error) {
		// An unknown node type cannot tell which credentials it needs.
		if (!(error instanceof UserError)) throw error;
		return null;
	}
}

/**
 * Lists the credentials that enabled nodes need and do not have, one entry for each type. A
 * credential in `unfinishedIds` is assigned, but its sign-in is not complete.
 */
export function findMissingCredentials(
	nodes: INode[],
	nodeTypes: INodeTypes,
	info: CredentialSetupInfo,
	unfinishedIds: ReadonlySet<string> = new Set(),
): MissingCredential[] {
	const nodesByType = new Map<string, INode[]>();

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
			if (assigned?.__aiGatewayManaged) continue;
			if (assigned?.id && !unfinishedIds.has(assigned.id)) continue;
			nodesByType.set(credentialType, [...(nodesByType.get(credentialType) ?? []), node]);
		}
	}

	return [...nodesByType].map(([credentialType, needing]) => ({
		credentialType,
		displayName: info.getDisplayName(credentialType),
		nodeNames: needing.map(({ name }) => name),
		// A one-click credential blocks HTTP Request nodes, so the user must set the allowed domains.
		oneClick:
			info.isOneClick(credentialType) && !needing.some(({ type }) => HTTP_NODE_TYPES.has(type)),
	}));
}

/**
 * Reads the state of each assigned credential, then lists the credentials that nodes still need.
 * Without `isConnected`, an ID is enough.
 */
export async function readMissingCredentials(
	nodes: INode[],
	nodeTypes: INodeTypes,
	info: CredentialSetupInfo,
	isConnected: (credentialId: string) => Promise<boolean> = async () => true,
): Promise<MissingCredential[]> {
	const assignedIds = new Set(
		nodes
			.filter(({ disabled }) => !disabled)
			.flatMap(({ credentials }) => Object.values(credentials ?? {}).map(({ id }) => id)),
	);
	const unfinishedIds = new Set<string>();
	await Promise.all(
		[...assignedIds].map(async (id) => {
			if (id && !(await isConnected(id))) unfinishedIds.add(id);
		}),
	);
	return findMissingCredentials(nodes, nodeTypes, info, unfinishedIds);
}

/**
 * Switches a node without a credential to a method that needs less work from the user: first one
 * with a saved credential, then one-click OAuth. For example, Slack defaults to a bot token,
 * which the user must create by hand. Returns the nodes that it changed.
 *
 * A method other than the default is a choice, so it does not change. The default is not a
 * choice, because AI clients often write default values into the workflow code.
 *
 * Only `authentication` changes. Other parameters also select a credential, but they control what
 * the node does. For example, the `protocol` of the FTP node also selects the server.
 */
export function preferReadyAuthentication(
	nodes: INode[],
	nodeTypes: INodeTypes,
	info: CredentialSetupInfo,
	savedTypes: ReadonlySet<string>,
): INode[] {
	const changed: INode[] = [];
	for (const { credentialType, nodeNames } of findMissingCredentials(nodes, nodeTypes, info)) {
		for (const node of nodes.filter(({ name }) => nodeNames.includes(name))) {
			if (HTTP_NODE_TYPES.has(node.type)) continue;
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
			const changesOnlyAuthentication = (type: string) =>
				Object.entries(
					getCredentialActivationParameters(
						description.credentials?.find(({ name }) => name === type)?.displayOptions,
					),
				).every(([name, value]) => name === 'authentication' || parameters[name] === value);
			const activate = (isSupported: (type: string) => boolean) =>
				resolveSupportedCredentialActivation(
					description,
					{ typeVersion: node.typeVersion, parameters },
					(type) => isSupported(type) && changesOnlyAuthentication(type),
				);
			const activation =
				activate((type) => savedTypes.has(type)) ??
				(info.isOneClick(credentialType) ? undefined : activate(info.isOneClick));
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
			if (isChosenByCode) continue;
			node.parameters = { ...node.parameters, ...activation.parameters };
			changed.push(node);
		}
	}
	return changed;
}
