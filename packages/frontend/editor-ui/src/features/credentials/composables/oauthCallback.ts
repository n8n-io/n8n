import { isOAuth2ErrorCode, OAUTH2_ERROR_CODES, type OAuth2ErrorCode } from '@n8n/api-types';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { getResourcePermissions } from '@n8n/permissions';
import { isRecord } from '@n8n/utils/is-record';
import { CREDENTIAL_EMPTY_VALUE } from 'n8n-workflow';
import type { ICredentialsDecryptedResponse, ICredentialsResponse } from '../credentials.types';

export { isOAuth2ErrorCode, OAUTH2_ERROR_CODES, type OAuth2ErrorCode };

export const OAUTH_CALLBACK_SUCCESS = 'success';
export const OAUTH_CALLBACK_ERROR = 'error';

const OAUTH_ERROR_REASON_KEYS = {
	invalid_client: 'nodeCredentials.oauth.errorReason.appSetup',
	unauthorized_client: 'nodeCredentials.oauth.errorReason.appSetup',
	invalid_scope: 'nodeCredentials.oauth.errorReason.appSetup',
	invalid_request: 'nodeCredentials.oauth.errorReason.appSetup',
	unsupported_grant_type: 'nodeCredentials.oauth.errorReason.appSetup',
	unsupported_response_type: 'nodeCredentials.oauth.errorReason.appSetup',
	invalid_grant: 'nodeCredentials.oauth.errorReason.tryAgain',
	server_error: 'nodeCredentials.oauth.errorReason.tryAgain',
	temporarily_unavailable: 'nodeCredentials.oauth.errorReason.tryAgain',
	access_denied: 'nodeCredentials.oauth.errorReason.permissionsNotApproved',
} as const satisfies Record<OAuth2ErrorCode, BaseTextKey>;

export function getOAuthCallbackErrorMessage(
	errorCode: OAuth2ErrorCode | undefined,
): string | undefined {
	if (!errorCode) return undefined;
	return useI18n().baseText(OAUTH_ERROR_REASON_KEYS[errorCode], {
		interpolate: { errorCode },
	});
}

export type OAuthCallbackResult =
	| { status: typeof OAUTH_CALLBACK_SUCCESS }
	| { status: typeof OAUTH_CALLBACK_ERROR; errorCode?: OAuth2ErrorCode };

export type OAuthFlowOutcome = OAuthCallbackResult | { status: 'aborted' } | { status: 'timeout' };

/** How long to wait for an OAuth flow to deliver a result before giving up. */
export const OAUTH_FLOW_TIMEOUT = 5 * 60 * 1000;

const POPUP_CLOSED_POLL_INTERVAL = 500;
const VERIFY_CONNECTED_INTERVAL = 2000;

/**
 * Open the OAuth popup synchronously from the click handler, before any
 * request. `window.open` only succeeds inside the click's transient user
 * activation: Chrome drops it after about 5 s, Safari and mobile browsers
 * drop it after the first await. The window opens on `about:blank`; set
 * `location.href` once the authorization URL is known and close it on every
 * exit. `signal` closes it on abort.
 */
export function openOAuthPopup(signal?: AbortSignal): Window | null {
	const params =
		'scrollbars=no,resizable=yes,status=no,titlebar=no,location=no,toolbar=no,menubar=no,width=500,height=700';
	const popup = window.open('about:blank', 'OAuth Authorization', params);

	signal?.addEventListener('abort', () => {
		popup?.close();
	});

	return popup;
}

/**
 * The OAuth callback page is served by the n8n backend and notifies the editor
 * UI that the flow finished. It signals completion over two channels:
 *
 * - `BroadcastChannel('oauth-callback')` — works when the callback page and the
 *   editor share the same origin.
 * - `window.opener.postMessage` — needed for embed setups where the editor and
 *   the n8n backend are served from different origins, which `BroadcastChannel`
 *   cannot bridge.
 *
 * Because any page can post a message to `window`, the `window` path must be
 * validated against the origins we trust (the current page and the configured
 * n8n editor base URL) and against the known payloads.
 */
export function getTrustedOAuthOrigins(editorBaseUrl: string): string[] {
	const origins = new Set<string>([window.location.origin]);
	try {
		origins.add(new URL(editorBaseUrl, window.location.origin).origin);
	} catch {
		// Ignore malformed base URLs; the current origin is still trusted.
	}
	return [...origins];
}

function parseOAuthCallbackPayload(data: unknown): OAuthCallbackResult | null {
	if (data === OAUTH_CALLBACK_SUCCESS) {
		return { status: OAUTH_CALLBACK_SUCCESS };
	}
	if (data === OAUTH_CALLBACK_ERROR) {
		return { status: OAUTH_CALLBACK_ERROR };
	}
	if (isRecord(data) && data.status === OAUTH_CALLBACK_ERROR) {
		return isOAuth2ErrorCode(data.errorCode)
			? { status: OAUTH_CALLBACK_ERROR, errorCode: data.errorCode }
			: { status: OAUTH_CALLBACK_ERROR };
	}
	return null;
}

/**
 * Validate an incoming `window` `message` event and return the OAuth result it
 * carries, or `null` when the event should be ignored (untrusted origin or an
 * unrelated payload).
 */
export function parseOAuthCallbackMessage(
	event: MessageEvent,
	trustedOrigins: string[],
): OAuthCallbackResult | null {
	if (!trustedOrigins.includes(event.origin)) return null;
	return parseOAuthCallbackPayload(event.data);
}

/**
 * Whether credential data contains OAuth token data, i.e. an OAuth flow has
 * completed for the credential. The backend never exposes the token itself;
 * its presence is signalled by a redacted placeholder value.
 */
export function isOAuthTokenDataSet(data: unknown): boolean {
	if (typeof data !== 'object' || data === null || !('oauthTokenData' in data)) return false;
	const { oauthTokenData } = data;
	return Boolean(oauthTokenData) && oauthTokenData !== CREDENTIAL_EMPTY_VALUE;
}

/** `isOAuthTokenDataSet` applied to a fetched credential's `data` field. */
export function hasOAuthTokenData(credential: unknown): boolean {
	if (typeof credential !== 'object' || credential === null || !('data' in credential)) {
		return false;
	}
	return isOAuthTokenDataSet(credential.data);
}

/**
 * Whether a saved OAuth credential can authenticate now. `fetched` is the
 * credential read with its data. Without data, fall back to the listing: a
 * user who can read but not edit a shared credential counts as connected.
 */
export function isOAuthCredentialConnected(
	stored: Pick<ICredentialsResponse, 'isResolvable' | 'connectedByMe' | 'scopes'> | undefined,
	fetched?: ICredentialsDecryptedResponse | ICredentialsResponse,
): boolean | undefined {
	if (fetched?.isResolvable) return fetched.connectedByMe;
	const data = fetched?.data;
	if (data && typeof data === 'object') {
		// Only the authorization code and PKCE grants need the user to sign in.
		return (
			Boolean(data.grantType && !['authorizationCode', 'pkce'].includes(String(data.grantType))) ||
			isOAuthTokenDataSet(data)
		);
	}
	if (stored?.isResolvable) return stored.connectedByMe;
	const permissions = getResourcePermissions(stored?.scopes).credential;
	return permissions.read === true && !permissions.update;
}

export interface WaitForOAuthCallbackOptions {
	popup: Window;
	trustedOrigins: string[];
	signal?: AbortSignal;
	/**
	 * Asks the backend whether the flow already completed for this credential.
	 * Only pass this for credentials that have no OAuth token data yet — an
	 * existing token would read as an immediate false success on reconnect.
	 */
	verifyConnected?: () => Promise<boolean>;
	timeoutMs?: number;
	/**
	 * Resolve as aborted when `popup.closed` becomes true and a final
	 * `verifyConnected` check does not confirm success. Enable this only for
	 * flows where prompt cancellation is more important than COOP compatibility:
	 * browsers also report COOP-severed popups as closed while they remain open.
	 *
	 */
	abortOnPopupClose?: boolean;
}

/**
 * Wait for an OAuth popup flow to finish and resolve with its outcome.
 *
 * A popup that reads as closed is NOT treated as failure: for providers that
 * respond with `Cross-Origin-Opener-Policy: same-origin` the browser severs
 * the opener relationship, after which `popup.closed` reads `true` while the
 * window is still open and the user is still authorizing. When the popup
 * reads as closed we instead start polling `verifyConnected` (when given) and
 * keep listening for callback messages until `timeoutMs` elapses or `signal`
 * aborts. Callers can opt into treating this signal as cancellation with
 * `abortOnPopupClose`, accepting that COOP-severed popups are indistinguishable
 * from popups the user actually closed.
 */
export async function waitForOAuthCallback({
	popup,
	trustedOrigins,
	signal,
	verifyConnected,
	timeoutMs = OAUTH_FLOW_TIMEOUT,
	abortOnPopupClose = false,
}: WaitForOAuthCallbackOptions): Promise<OAuthFlowOutcome> {
	return await new Promise((resolve) => {
		const oauthChannel = new BroadcastChannel('oauth-callback');
		let settled = false;
		let verifyTimer: ReturnType<typeof setInterval> | undefined;
		let verifyInFlight = false;

		function settle(outcome: OAuthFlowOutcome) {
			if (settled) return;
			settled = true;
			oauthChannel.removeEventListener('message', onChannelMessage);
			oauthChannel.close();
			window.removeEventListener('message', onWindowMessage);
			signal?.removeEventListener('abort', onAbort);
			clearInterval(popupClosedPoll);
			if (verifyTimer !== undefined) clearInterval(verifyTimer);
			clearTimeout(timeoutTimer);
			resolve(outcome);
		}

		function onChannelMessage(event: MessageEvent) {
			settle(parseOAuthCallbackPayload(event.data) ?? { status: OAUTH_CALLBACK_ERROR });
		}

		// Cross-origin embed fallback: the callback page also posts to the opener.
		function onWindowMessage(event: MessageEvent) {
			const result = parseOAuthCallbackMessage(event, trustedOrigins);
			if (result === null) return;
			settle(result);
		}

		function onAbort() {
			settle({ status: 'aborted' });
		}

		async function verify() {
			if (verifyInFlight || settled || !verifyConnected) return;
			verifyInFlight = true;
			try {
				const connected = await verifyConnected();
				if (connected) {
					settle({ status: OAUTH_CALLBACK_SUCCESS });
				} else {
					if (abortOnPopupClose && popup.closed) settle({ status: 'aborted' });
				}
			} catch {
				// Treat verification errors as "not connected yet" and keep waiting.
			} finally {
				verifyInFlight = false;
			}
		}

		const popupClosedPoll = setInterval(() => {
			if (!popup.closed) return;
			clearInterval(popupClosedPoll);
			if (verifyConnected) {
				void verify();
				verifyTimer = setInterval(() => {
					void verify();
				}, VERIFY_CONNECTED_INTERVAL);
			} else if (abortOnPopupClose) {
				settle({ status: 'aborted' });
			}
		}, POPUP_CLOSED_POLL_INTERVAL);

		const timeoutTimer = setTimeout(() => settle({ status: 'timeout' }), timeoutMs);

		oauthChannel.addEventListener('message', onChannelMessage);
		window.addEventListener('message', onWindowMessage);
		signal?.addEventListener('abort', onAbort);
		if (signal?.aborted) onAbort();
	});
}
