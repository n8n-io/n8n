import { composeCredentialNameWithUser } from '@/features/credentials/templatedAuth.utils';

/**
 * "Notion" + user → "Notion MCP (Jan D)". The default name of a credential
 * that a connection to an MCP server creates. It names the server and the
 * creator, so other users can identify the credential.
 */
export function mcpCredentialName(
	serverTitle: string,
	user: Parameters<typeof composeCredentialNameWithUser>[1],
): string {
	return composeCredentialNameWithUser(`${serverTitle} MCP`, user);
}
