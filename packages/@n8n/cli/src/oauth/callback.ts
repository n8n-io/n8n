import * as http from 'node:http';

import { REDIRECT_PATH } from './protocol';

const CALLBACK_TIMEOUT_MS = 5 * 60_000;

const page = (message: string) =>
	`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>n8n CLI</title></head><body style="font-family:sans-serif;text-align:center;margin-top:20vh"><p>${message}</p></body></html>`;

export interface CallbackExpectation {
	state: string;
	issuer: string;
}

/** The callback does not belong to this sign-in. */
export class CallbackMismatchError extends Error {}

/** Read the authorization code from the parameters of the redirect. */
export function readCallback(params: URLSearchParams, expected: CallbackExpectation): string {
	if (params.get('state') !== expected.state) {
		throw new CallbackMismatchError('The response does not belong to this sign-in');
	}
	const issuer = params.get('iss');
	if (issuer !== null && issuer !== expected.issuer) {
		throw new CallbackMismatchError('The response comes from a different instance');
	}
	const error = params.get('error');
	if (error) {
		throw new Error(`Sign-in failed: ${params.get('error_description') ?? error}`);
	}
	const code = params.get('code');
	if (!code) throw new Error('Sign-in failed: the response has no code');
	return code;
}

export interface CallbackListener {
	redirectUri: string;
	/** Resolves with the authorization code. */
	waitForCode(): Promise<string>;
	close(): void;
}

/** Listen on a free loopback port for the redirect from the browser. */
export async function startCallbackListener(
	expected: CallbackExpectation,
): Promise<CallbackListener> {
	let resolveCode: (code: string) => void = () => {};
	let rejectCode: (error: unknown) => void = () => {};
	const codePromise = new Promise<string>((resolve, reject) => {
		resolveCode = resolve;
		rejectCode = reject;
	});
	// The caller can close the listener before it waits for the code.
	codePromise.catch(() => {});

	const server = http.createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://127.0.0.1');
		const respond = (status: number, message: string) => {
			res.writeHead(status, {
				'Content-Type': 'text/html; charset=utf-8',
				'Cache-Control': 'no-store',
				Connection: 'close',
			});
			res.end(page(message));
		};

		if (req.method !== 'GET' || url.pathname !== REDIRECT_PATH) {
			respond(404, 'Not found.');
			return;
		}

		try {
			const code = readCallback(url.searchParams, expected);
			respond(200, 'The n8n CLI received your approval. You can close this tab.');
			resolveCode(code);
		} catch (error) {
			respond(400, 'Sign-in failed. Return to your terminal for details.');
			// Any local page can call this port, so a foreign response must not end the sign-in.
			if (!(error instanceof CallbackMismatchError)) rejectCode(error);
		}
	});

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	const address = server.address();
	if (address === null || typeof address === 'string') {
		server.close();
		throw new Error('Could not open a local port for the sign-in');
	}

	const timeout = setTimeout(() => {
		rejectCode(new Error("Sign-in timed out. Run 'n8n-cli login' to try again."));
	}, CALLBACK_TIMEOUT_MS);

	return {
		redirectUri: `http://127.0.0.1:${address.port}${REDIRECT_PATH}`,
		waitForCode: async () => await codePromise,
		close: () => {
			clearTimeout(timeout);
			server.close();
		},
	};
}
