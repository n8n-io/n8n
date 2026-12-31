import { readConfig, writeConfig, type CliConfig, type OAuthSession } from '../config';
import { withConfigLock } from './config-lock';
import { revokeSession } from './protocol';
import { SavedOAuthSession } from './session';

type Connection = Pick<CliConfig, 'url' | 'apiEndpoint'>;

export const PREVIOUS_SESSION_NOT_REVOKED =
	'The instance did not confirm the end of the previous browser sign-in. That session can stay active until it expires.';

export interface SaveResult {
	/** False when a browser sign-in was replaced, but the server did not confirm its end. */
	previousSessionEnded: boolean;
}

/** Save an API key. The config holds one credential, so this ends a browser sign-in. */
export async function saveApiKey(values: { apiKey: string } & Connection): Promise<SaveResult> {
	return await withConfigLock(async () => {
		const { oauth: previous, ...config } = readConfig();
		writeConfig({ ...config, ...values });
		return { previousSessionEnded: previous ? await revokeSession(previous) : true };
	});
}

/** Save a browser sign-in in place of the current credential, then end the previous sign-in. */
export async function saveOAuthSession(
	oauth: OAuthSession,
	connection: Connection,
): Promise<SaveResult> {
	const { previous, previousSessionEnded } = await withConfigLock(async () => {
		const { apiKey: _replaced, oauth: previous, ...config } = readConfig();
		writeConfig({ ...config, ...connection, oauth });
		return {
			previous,
			previousSessionEnded: previous ? await revokeSession(previous) : true,
		};
	});

	// The revocation also ended the new access token when both sign-ins use one client.
	if (previous?.issuer === oauth.issuer && previous.clientId === oauth.clientId) {
		try {
			await new SavedOAuthSession(oauth).replaceAccessToken(oauth.accessToken);
		} catch {
			// The next command gets a 401 and refreshes the session itself.
		}
	}
	return { previousSessionEnded };
}

/** Remember the client ID now, so a cancelled sign-in does not register one more client. */
export async function saveOAuthClient(issuer: string, clientId: string): Promise<void> {
	await withConfigLock(async () => {
		const config = readConfig();
		writeConfig({ ...config, oauthClients: { ...config.oauthClients, [issuer]: clientId } });
	});
}

export type LogoutResult = 'no-session' | 'logged-out' | 'not-revoked';

/** Remove the saved credential. The URL and the client ID stay for the next login. */
export async function removeCredentials(): Promise<LogoutResult> {
	return await withConfigLock(async () => {
		const { apiKey, oauth, ...config } = readConfig();
		if (!apiKey && !oauth) return 'no-session';

		const revoked = oauth ? await revokeSession(oauth) : true;
		writeConfig(config);
		return revoked ? 'logged-out' : 'not-revoked';
	});
}
