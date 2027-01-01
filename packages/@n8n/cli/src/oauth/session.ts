import { isSameUrl } from '../api-url';
import { ApiError } from '../api-error';
import { readConfig, writeConfig, type OAuthSession } from '../config';
import { withConfigLock } from './config-lock';
import { OAuthError, refreshTokens } from './protocol';

const EXPIRY_MARGIN_MS = 60_000;

/** Gives the API client a valid access token. */
export interface AccessTokenProvider {
	getAccessToken(): Promise<string>;
	/** Get a new token after the API rejected `rejectedToken`. */
	replaceAccessToken(rejectedToken: string): Promise<string>;
}

function isExpiring(session: OAuthSession): boolean {
	return session.expiresAt - Date.now() < EXPIRY_MARGIN_MS;
}

function sessionExpiredError(session: OAuthSession): ApiError {
	return new ApiError(
		401,
		`Your session for ${session.issuer} has expired`,
		"Run 'n8n-cli login' to sign in again.",
	);
}

/** The saved browser sign-in. Refreshes the tokens and saves them for the next command. */
export class SavedOAuthSession implements AccessTokenProvider {
	constructor(private session: OAuthSession) {}

	async getAccessToken(): Promise<string> {
		if (!isExpiring(this.session)) return this.session.accessToken;
		return await this.replaceAccessToken(this.session.accessToken);
	}

	async replaceAccessToken(rejectedToken: string): Promise<string> {
		return await withConfigLock(async () => {
			const config = readConfig();
			const saved = config.oauth;
			if (!saved || !isSameUrl(saved.resource, this.session.resource)) {
				throw sessionExpiredError(this.session);
			}

			// A new sign-in replaced the session. Do not continue a command as another user.
			if (saved.userId !== this.session.userId) {
				throw new ApiError(401, 'You signed in as a different user', 'Run the command again.');
			}

			// Another command refreshed the session while this one waited for the lock.
			if (saved.accessToken !== rejectedToken && !isExpiring(saved)) {
				this.session = saved;
				return saved.accessToken;
			}

			try {
				this.session = { ...saved, ...(await refreshTokens(saved)) };
			} catch (error) {
				if (!(error instanceof OAuthError)) throw error;
				if (error.code === 'invalid_grant' || error.code === 'invalid_client') {
					delete config.oauth;
					writeConfig(config);
					throw sessionExpiredError(saved);
				}
				throw new ApiError(
					error.status,
					`Could not refresh your session: ${error.message}`,
					'Try again later.',
				);
			}

			writeConfig({ ...config, oauth: this.session });
			return this.session.accessToken;
		});
	}
}
