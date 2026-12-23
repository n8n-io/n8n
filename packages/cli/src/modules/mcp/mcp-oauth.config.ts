import { Config, Env } from '@n8n/config';
import { z } from 'zod';

const nonNegativeIntegerSchema = z.number({ coerce: true }).int().nonnegative();

/**
 * Refresh token handling for the MCP OAuth server.
 */
@Config
export class McpOAuthConfig {
	/**
	 * Whether n8n ends an OAuth sign-in when a client sends a refresh token that it
	 * already exchanged, after the grace period ends. n8n then revokes the refresh
	 * tokens of that sign-in and the user's access tokens for that client, and the
	 * client must authorize again. Set to false if a client keeps losing access
	 * because it reuses old refresh tokens.
	 */
	@Env('N8N_OAUTH_SERVER_REFRESH_TOKEN_REUSE_REVOCATION_ENABLED')
	refreshTokenReuseRevocationEnabled: boolean = true;

	/**
	 * Time in seconds after a refresh token is exchanged during which n8n still
	 * accepts that token and returns the current tokens of the same sign-in. This
	 * lets clients that send parallel refresh requests keep working, for example
	 * several browser tabs of one chat. Set to 0 to accept each refresh token only
	 * once, which ends the sign-in of a client that sends parallel refresh requests.
	 */
	@Env('N8N_OAUTH_SERVER_REFRESH_TOKEN_REUSE_GRACE_SECONDS', nonNegativeIntegerSchema)
	refreshTokenReuseGraceSeconds: number = 30;
}
