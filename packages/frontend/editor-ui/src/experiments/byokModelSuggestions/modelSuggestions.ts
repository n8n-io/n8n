import type { INodeCredentialsDetails } from 'n8n-workflow';

export interface SuggestedModel {
	/** Shown in the button label. */
	label: string;
	nodeType: string;
	credentialType: string;
}

/** Lower-cost chat models that Gateway credits serve. */
export const SUGGESTED_MODELS: SuggestedModel[] = [
	{
		label: 'Kimi',
		nodeType: '@n8n/n8n-nodes-langchain.lmChatMoonshot',
		credentialType: 'moonshotApi',
	},
	{
		label: 'Qwen',
		nodeType: '@n8n/n8n-nodes-langchain.lmChatAlibabaCloud',
		credentialType: 'alibabaCloudApi',
	},
];

const CHAT_MODEL_NODE_TYPE = /^@n8n\/n8n-nodes-langchain\.lmChat/;

export function isSuggestibleChatModel(nodeType: string): boolean {
	return (
		CHAT_MODEL_NODE_TYPE.test(nodeType) &&
		!SUGGESTED_MODELS.some((model) => model.nodeType === nodeType)
	);
}

/** The first credential slot that holds the user's own credential. */
export function getOwnCredentialType(
	credentials: Record<string, INodeCredentialsDetails> | undefined,
): string | undefined {
	return Object.entries(credentials ?? {}).find(
		([, credential]) => !!credential.id && !credential.__aiGatewayManaged,
	)?.[0];
}
