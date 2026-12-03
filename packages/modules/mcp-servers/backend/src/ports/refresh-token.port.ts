import type { OperationContext } from '@n8n/db';

/**
 * Deletes OAuth tokens of the shared OAuth server for a custom MCP server. The resource of a
 * server is its URL. Blocking a person deletes their refresh tokens only; the block check refuses
 * their access tokens immediately. Resource-wide deletion deletes both refresh and access tokens so
 * moving a server back to an earlier URL never revives old access tokens.
 */
export abstract class RefreshTokenPort {
	/** The refresh tokens of one person for one server, on all of their clients. Returns the count. */
	abstract deleteForPerson(
		resource: string,
		userId: string,
		ctx?: OperationContext,
	): Promise<number>;

	/** All refresh and access tokens of all people for one server URL. Returns the count. */
	abstract deleteForResource(resource: string, ctx?: OperationContext): Promise<number>;
}
