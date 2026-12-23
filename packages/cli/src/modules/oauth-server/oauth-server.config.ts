import { Config, Env } from '@n8n/config';
import { z } from 'zod/v3';

const nonNegativeIntegerSchema = z.number({ coerce: true }).int().nonnegative();

// Each limit accepts `0` to disable IP rate limiting for its endpoint.
const rateLimitSchema = nonNegativeIntegerSchema;

/**
 * IP rate limits and refresh token handling for the OAuth server endpoints.
 */
@Config
export class OAuthServerConfig {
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

	/** Maximum number of client registration requests per IP per 5 minutes. */
	@Env('N8N_OAUTH_SERVER_REGISTER_RATE_LIMIT', rateLimitSchema)
	rateLimitRegister: number = 10;

	/** Maximum number of authorize requests per IP per 5 minutes. */
	@Env('N8N_OAUTH_SERVER_AUTHORIZE_RATE_LIMIT', rateLimitSchema)
	rateLimitAuthorize: number = 50;

	/** Maximum number of token requests per IP per 5 minutes. */
	@Env('N8N_OAUTH_SERVER_TOKEN_RATE_LIMIT', rateLimitSchema)
	rateLimitToken: number = 20;

	/** Maximum number of revoke requests per IP per 5 minutes. */
	@Env('N8N_OAUTH_SERVER_REVOKE_RATE_LIMIT', rateLimitSchema)
	rateLimitRevoke: number = 30;

	/**
	 * Maximum number of OAuth metadata discovery requests (the `.well-known/*`
	 * endpoints) per IP per 5 minutes.
	 */
	@Env('N8N_OAUTH_SERVER_WELL_KNOWN_RATE_LIMIT', rateLimitSchema)
	rateLimitWellKnown: number = 100;
}
