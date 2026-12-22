/**
 * Static utility functions for OAuth URL building
 */
export class OAuthHelpers {
	/**
	 * Build success redirect URL with authorization code
	 * Used when user approves consent
	 *
	 * `issuer` is the RFC 9207 issuer identifier (the instance origin, matching
	 * the `issuer` advertised in authorization-server metadata). Clients use it
	 * to detect authorization-server mix-up.
	 */
	static buildSuccessRedirectUrl(
		redirectUri: string,
		code: string,
		state: string | null,
		issuer: string,
	): string {
		const targetUrl = new URL(redirectUri);
		targetUrl.searchParams.set('code', code);
		if (state) {
			targetUrl.searchParams.set('state', state);
		}
		targetUrl.searchParams.set('iss', issuer);
		return targetUrl.toString();
	}

	/**
	 * Build error redirect URL
	 * Used when user denies consent or errors occur
	 *
	 * `issuer` is the RFC 9207 issuer identifier; see `buildSuccessRedirectUrl`.
	 */
	static buildErrorRedirectUrl(
		redirectUri: string,
		error: string,
		errorDescription: string,
		state: string | null,
		issuer: string,
	): string {
		const targetUrl = new URL(redirectUri);
		targetUrl.searchParams.set('error', error);
		targetUrl.searchParams.set('error_description', errorDescription);
		if (state) {
			targetUrl.searchParams.set('state', state);
		}
		targetUrl.searchParams.set('iss', issuer);
		return targetUrl.toString();
	}

	/**
	 * Set the RFC 9207 `iss` parameter on an absolute redirect URL, replacing
	 * any pre-existing value (e.g. one baked into the client's registered
	 * redirect URI) so the response always asserts this server's identity.
	 * Relative URLs (internal redirects, e.g. to the consent screen) are
	 * returned unchanged.
	 */
	static setIssuerParam(url: string, issuer: string): string {
		if (!URL.canParse(url)) return url;

		const targetUrl = new URL(url);
		targetUrl.searchParams.set('iss', issuer);
		return targetUrl.toString();
	}

	/** The form encoding writes a space as `+` (RFC 6749 appendix B). */
	private static formDecode(value: string): string {
		return decodeURIComponent(value.replace(/\+/g, ' '));
	}

	/**
	 * Client id from a `client_secret_basic` Authorization header, which carries
	 * it as the form-encoded username (RFC 6749 §2.3.1). Returns the username
	 * only, so the secret never reaches a caller.
	 */
	static basicAuthClientId(header?: string): string | undefined {
		const encoded = /^Basic (\S+)$/i.exec(header ?? '')?.[1];
		if (!encoded) return undefined;

		const [username] = Buffer.from(encoded, 'base64').toString('utf8').split(':');
		if (!username) return undefined;

		try {
			return OAuthHelpers.formDecode(username);
		} catch {
			// A client that did not form-encode its id; report it as sent.
			return username;
		}
	}

	/**
	 * Client id and secret from a `client_secret_basic` Authorization header,
	 * both form-encoded (RFC 6749 §2.3.1). A secret can hold a colon, so only the
	 * first colon separates the two. Only client authentication calls this. For
	 * a log line, use `basicAuthClientId`.
	 */
	static basicAuthCredentials(
		header?: string,
	): { clientId: string; clientSecret: string } | undefined {
		const encoded = /^Basic (\S+)$/i.exec(header ?? '')?.[1];
		if (!encoded) return undefined;

		const decoded = Buffer.from(encoded, 'base64').toString('utf8');

		const [username, password] = [
			decoded.substring(0, decoded.indexOf(':')),
			decoded.substring(decoded.indexOf(':') + 1),
		];
		if (!username || !password) return undefined;

		try {
			return {
				clientId: OAuthHelpers.formDecode(username),
				clientSecret: OAuthHelpers.formDecode(password),
			};
		} catch {
			// A client that did not form-encode its id or secret; report them as sent.
			return {
				clientId: username,
				clientSecret: password,
			};
		}
	}
}
