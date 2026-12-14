/** One served request of an AI client, with the access token that admitted it. */
export interface OAuthClientUse {
	userId: string;
	clientId: string;
	accessToken: string;
}

/**
 * The "Last used" time of the OAuth grants of n8n's own authorization server. Settings > MCP
 * shows it for each connected client, also for a client that only connects to custom servers.
 */
export abstract class OAuthClientUsagePort {
	/** Best effort: never throws and never waits for the database. */
	abstract recordUse(use: OAuthClientUse): void;
}
