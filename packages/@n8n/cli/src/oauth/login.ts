import { N8nClient } from '../client';
import { readConfig, type OAuthSession } from '../config';
import { readCallback, startCallbackListener } from './callback';
import {
	buildAuthorizationUrl,
	createPkce,
	createState,
	discover,
	exchangeCode,
	isClientRegistered,
	registerClient,
	REGISTERED_REDIRECT_URI,
	revokeSession,
	type AuthorizationServer,
} from './protocol';
import { saveOAuthClient } from './saved-credentials';
import { resolveApiUrl } from '../api-url';

async function getClientId(server: AuthorizationServer): Promise<string> {
	const saved = readConfig().oauthClients?.[server.issuer];
	if (saved && (await isClientRegistered(server, saved))) return saved;

	const clientId = await registerClient(server);
	await saveOAuthClient(server.issuer, clientId);
	return clientId;
}

/** The user ID is the subject of the access token. The API verifies the token, not the CLI. */
function readSubject(accessToken: string): string | undefined {
	try {
		const payload: unknown = JSON.parse(
			Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf-8'),
		);
		if (typeof payload === 'object' && payload !== null && 'sub' in payload) {
			return typeof payload.sub === 'string' ? payload.sub : undefined;
		}
	} catch {}
	return undefined;
}

/** Only some roles can read users, so a missing email is not an error. */
async function readEmail(client: N8nClient, accessToken: string): Promise<string | undefined> {
	const userId = readSubject(accessToken);
	if (!userId) return undefined;
	try {
		const { email } = await client.getUser(userId);
		return typeof email === 'string' ? email : undefined;
	} catch {
		return undefined;
	}
}

export interface BrowserLoginOptions {
	url: string;
	apiEndpoint: string;
	/** Show the URL to the user and open it if possible. */
	onAuthorizationUrl: (url: string) => void;
	/** Ask the user for the URL that the browser was sent to. Replaces the local listener. */
	askForRedirectUrl?: () => Promise<string>;
}

/** Sign in through the browser. The caller saves the returned session. */
export async function loginWithBrowser(options: BrowserLoginOptions): Promise<OAuthSession> {
	const { instanceUrl, apiUrl } = resolveApiUrl(options.url, options.apiEndpoint);
	const server = await discover(instanceUrl, apiUrl);
	const clientId = await getClientId(server);

	const state = createState();
	const { verifier, challenge } = createPkce();
	const expected = { state, issuer: server.issuer };
	const authorizationUrl = (redirectUri: string) =>
		buildAuthorizationUrl(server, { clientId, redirectUri, state, challenge });

	let redirectUri = REGISTERED_REDIRECT_URI;
	let code: string;
	if (options.askForRedirectUrl) {
		options.onAuthorizationUrl(authorizationUrl(redirectUri));
		const answer = await options.askForRedirectUrl();
		if (!URL.canParse(answer)) throw new Error('Sign-in failed: that is not a complete URL');
		code = readCallback(new URL(answer).searchParams, expected);
	} else {
		const listener = await startCallbackListener(expected);
		try {
			redirectUri = listener.redirectUri;
			options.onAuthorizationUrl(authorizationUrl(redirectUri));
			code = await listener.waitForCode();
		} finally {
			listener.close();
		}
	}

	// A revocation ends every access token of the client, so do it before the new one exists.
	const previous = readConfig().oauth;
	if (previous) await revokeSession(previous);

	const tokens = await exchangeCode(server, { clientId, code, redirectUri, verifier });

	const client = new N8nClient({
		baseUrl: options.url,
		apiEndpoint: options.apiEndpoint,
		accessTokens: {
			getAccessToken: async () => tokens.accessToken,
			replaceAccessToken: async () => tokens.accessToken,
		},
	});
	await client.discover();

	return {
		resource: server.resource,
		issuer: server.issuer,
		clientId,
		tokenEndpoint: server.tokenEndpoint,
		revocationEndpoint: server.revocationEndpoint,
		...tokens,
		email: await readEmail(client, tokens.accessToken),
	};
}
