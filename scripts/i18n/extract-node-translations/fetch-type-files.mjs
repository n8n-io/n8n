#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SCRIPT = 'scripts/i18n/extract-node-translations/fetch-type-files.mjs';
const USAGE = `Usage: node ${SCRIPT} --host <n8n url> --email <email> --output <folder>
The password for --email is read from N8N_PASSWORD. An MFA code, if the account needs one, is read from N8N_MFA_CODE.
`;

const OPTIONS = {
	host: { type: 'string' },
	email: { type: 'string' },
	output: { type: 'string' },
};

const AUTH_COOKIE_NAME = 'n8n-auth';

const SIGN_IN_HINT =
	'If the account uses MFA, set N8N_MFA_CODE. If the instance uses SSO, copy the files in a browser.';

/** Signs in to an instance and returns the parsed `/types/nodes.json` and `/types/credentials.json`. */
export async function fetchTypeFiles({ host, email, password, mfaCode }) {
	const baseUrl = host.replace(/\/+$/, '');
	const authCookie = await signIn(baseUrl, { email, password, mfaCode });

	return {
		nodes: await fetchJsonArray(`${baseUrl}/types/nodes.json`, authCookie),
		credentials: await fetchJsonArray(`${baseUrl}/types/credentials.json`, authCookie),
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

export async function run({ argv, stderr, env = process.env }) {
	let parsedArgs;
	try {
		parsedArgs = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: false });
	} catch (error) {
		stderr.write(`${error.message}\n${USAGE}`);
		return 1;
	}

	const { host, email, output: outputDir } = parsedArgs.values;
	if (!host || !email || !outputDir) {
		stderr.write(USAGE);
		return 1;
	}

	if (!env.N8N_PASSWORD) {
		stderr.write(`Set the environment variable N8N_PASSWORD.\n${USAGE}`);
		return 1;
	}

	try {
		const { nodes, credentials } = await fetchTypeFiles({
			host,
			email,
			password: env.N8N_PASSWORD,
			mfaCode: env.N8N_MFA_CODE,
		});

		mkdirSync(outputDir, { recursive: true });
		writeFileSync(join(outputDir, 'nodes.json'), JSON.stringify(nodes));
		writeFileSync(join(outputDir, 'credentials.json'), JSON.stringify(credentials));
	} catch (error) {
		stderr.write(`${error.message}\n`);
		return 1;
	}

	stderr.write(`Wrote nodes.json and credentials.json to ${outputDir}.\n`);
	return 0;
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
	process.exitCode = await run({ argv: process.argv.slice(2), stderr: process.stderr });
}
