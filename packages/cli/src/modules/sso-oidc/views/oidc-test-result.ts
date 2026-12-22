import type { OidcLoginFallbackReason, OidcLoginPath } from '../oidc-login-path';

const PAGE_STYLES = `
body { background: rgb(251,252,254); font-family: 'Open Sans', sans-serif; padding: 10px; margin: auto; max-width: 700px; }
h1 { font-size: 16px; font-weight: 400; margin: 0 0 10px 0; }
h2 { color: rgb(0, 0, 0); font-size: 12px; font-weight: 400; margin: 0 0 10px 0; }
button { border: 1px solid rgb(219, 223, 231); background: rgb(255, 255, 255); border-radius: 4px; padding: 10px; cursor: pointer; font: inherit; }
ul { border: 1px solid rgb(219, 223, 231); border-radius: 4px; padding: 10px; }
li { list-style: none; margin: 0; color: rgb(125, 125, 125); font-size: 12px; }
details { margin-top: 24px; text-align: left; border: 1px solid rgb(219, 223, 231); border-radius: 4px; padding: 8px 12px; }
summary { cursor: pointer; font-size: 12px; color: rgb(70, 70, 70); padding: 4px 0; }
.claims-section { margin-top: 12px; }
.claims-section h3 { font-size: 12px; font-weight: 600; margin: 0 0 6px 0; color: rgb(0, 0, 0); }
.claims-section pre { background: white; border: 1px solid rgb(219, 223, 231); border-radius: 4px; padding: 10px; margin: 0; max-height: 320px; overflow: auto; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; white-space: pre; }
.claims-warning { color: rgb(125, 125, 125); font-size: 11px; margin: 0 0 12px 0; }
`;

function escapeHtml(value: unknown): string {
	return String(value ?? '(n/a)')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function renderClaimsSection(label: string, payload: Record<string, unknown>): string {
	const json = JSON.stringify(payload, null, 2);
	return `
	<div class="claims-section">
		<h3>${escapeHtml(label)}</h3>
		<pre>${escapeHtml(json)}</pre>
	</div>`;
}

const LOGIN_PATH_SOURCE_LABELS: Record<OidcLoginPath['path'], string> = {
	'trusted-source': 'Trusted source',
	'settings-row': 'Saved OIDC settings',
};

const FALLBACK_REASON_SENTENCES: Record<OidcLoginFallbackReason, string> = {
	'source-unreadable': "n8n couldn't read the trusted source.",
	'no-holder': "There isn't exactly one trusted source for OIDC login.",
	'discovery-failed': "n8n couldn't run discovery with the settings of the trusted source.",
	'idp-error': 'The identity provider returned an error.',
	'code-exchange-failed': "n8n couldn't exchange the authorization code.",
	'token-invalid': "n8n couldn't read the claims of the ID token.",
	'userinfo-failed': "n8n couldn't get the user info.",
	'unexpected-error': 'An unexpected error occurred.',
};

/**
 * Shows which settings the test used and, after a fallback, why. Without a login path the
 * result is empty, so the page is the same as before.
 */
function renderLoginPath(loginPath: OidcLoginPath | undefined): string {
	if (!loginPath) return '';

	const fallbackLine = loginPath.fallbackReason
		? `
		<li><strong>Fallback reason:</strong> ${escapeHtml(FALLBACK_REASON_SENTENCES[loginPath.fallbackReason])}</li>`
		: '';

	return `
	<h2>Settings used for this test:</h2>
	<ul>
		<li><strong>Source:</strong> ${escapeHtml(LOGIN_PATH_SOURCE_LABELS[loginPath.path])}</li>${fallbackLine}
	</ul>`;
}

/**
 * The click handler lives in a script that carries the response's Content-Security-Policy
 * nonce. An event-handler attribute such as `onclick` cannot carry a nonce, so a policy
 * with `script-src` always refuses it.
 */
function renderCloseButton(cspNonce: string): string {
	return `<button id="close-window">You can close this window now</button>
	<script nonce="${escapeHtml(cspNonce)}">
		document.getElementById('close-window').addEventListener('click', () => window.close());
	</script>`;
}

export function renderOidcTestSuccess(
	{
		claims,
		userInfo,
		loginPath,
	}: {
		claims: Record<string, unknown>;
		userInfo: Record<string, unknown>;
		/** Where the test read its settings. When it is absent, the page has no settings section. */
		loginPath?: OidcLoginPath;
	},
	cspNonce: string,
): string {
	const email = escapeHtml(userInfo.email);
	const firstName = escapeHtml(userInfo.given_name);
	const lastName = escapeHtml(userInfo.family_name);
	const sub = escapeHtml(userInfo.sub);

	return `<!DOCTYPE html>
<html>
<head><title>n8n - OIDC Connection Test Result</title><style>${PAGE_STYLES}h1 { color: rgb(0, 0, 0); }</style></head>
<body>
<div style="text-align:center">
	<h1>OIDC Connection Test was successful</h1>
	${renderCloseButton(cspNonce)}
	<p></p>
	<h2>Here are the attributes returned by your OIDC provider:</h2>
	<ul>
		<li><strong>Email:</strong> ${email}</li>
		<li><strong>First Name:</strong> ${firstName}</li>
		<li><strong>Last Name:</strong> ${lastName}</li>
		<li><strong>Subject:</strong> ${sub}</li>
	</ul>${renderLoginPath(loginPath)}
	<details>
		<summary>Show full claims (for debugging role mapping)</summary>
		<p class="claims-warning">Contains identity data from your IdP. Avoid sharing publicly.</p>
		${renderClaimsSection('ID token claims', claims)}
		${renderClaimsSection('Userinfo endpoint response', userInfo)}
	</details>
</div>
</body>
</html>`;
}

export function renderOidcTestFailure(error: unknown, cspNonce: string): string {
	const message = escapeHtml(error instanceof Error ? error.message : String(error));

	return `<!DOCTYPE html>
<html>
<head><title>n8n - OIDC Connection Test Result</title><style>${PAGE_STYLES}h1 { color: rgb(240, 60, 60); }</style></head>
<body>
<div style="text-align:center">
	<h1>OIDC Connection Test failed</h1>
	<h2>${message}</h2>
	${renderCloseButton(cspNonce)}
</div>
</body>
</html>`;
}
