const AUTH_COOKIE_NAME = 'n8n-auth';

const SIGN_IN_HINT =
	'If the account uses MFA, set N8N_MFA_CODE. If the instance uses SSO, use --nodes and --credentials.';

/** Signs in to an instance and returns the parsed `/types/nodes.json` and `/types/credentials.json`. */
export async function fetchTypeFiles({ host, email, password, mfaCode }) {
	const baseUrl = host.replace(/\/+$/, '');
	const authCookie = await signIn(baseUrl, { email, password, mfaCode });

	return {
		nodeDescriptions: await fetchJsonArray(`${baseUrl}/types/nodes.json`, authCookie),
		credentialTypes: await fetchJsonArray(`${baseUrl}/types/credentials.json`, authCookie),
	};
}

async function signIn(baseUrl, { email, password, mfaCode }) {
	const url = `${baseUrl}/rest/login`;
	const response = await request(url, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ emailOrLdapLoginId: email, password, ...(mfaCode && { mfaCode }) }),
	});

	if (!response.ok) {
		throw new Error(
			`Cannot sign in to ${baseUrl}: ${await describeFailure(response)} ${SIGN_IN_HINT}`,
		);
	}

	const authCookie = response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(';')[0])
		.find((cookie) => cookie.startsWith(`${AUTH_COOKIE_NAME}=`));
	if (!authCookie) {
		throw new Error(`Cannot sign in to ${baseUrl}: the server did not return a session cookie.`);
	}

	return authCookie;
}

async function fetchJsonArray(url, authCookie) {
	const response = await request(url, { headers: { cookie: authCookie } });
	if (!response.ok) {
		throw new Error(`Cannot read ${url}: ${await describeFailure(response)}`);
	}

	const parsed = await response.json().catch((error) => {
		throw new Error(`Cannot read ${url}: ${error.message}`);
	});
	if (!Array.isArray(parsed)) {
		throw new Error(`${url} must contain a JSON array.`);
	}
	return parsed;
}

async function request(url, init) {
	try {
		return await fetch(url, init);
	} catch (error) {
		throw new Error(`Cannot reach ${url}: ${error.cause?.message ?? error.message}`);
	}
}

async function describeFailure(response) {
	const body = await response.json().catch(() => undefined);
	const message = typeof body?.message === 'string' ? ` ${body.message}` : '';
	return `HTTP ${response.status}.${message}`;
}
