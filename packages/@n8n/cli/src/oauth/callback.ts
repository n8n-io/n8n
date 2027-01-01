import * as http from 'node:http';

import { renderCallbackPage, type CallbackPage } from './callback-page';
import { REDIRECT_PATH } from './protocol';

const CALLBACK_TIMEOUT_MS = 5 * 60_000;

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
		const respond = (status: number, page: CallbackPage, onSent = () => {}) => {
			// The caller closes the listener after this, so the browser must have the page first.
			res.once('close', onSent);
			res.writeHead(status, {
				'Content-Type': 'text/html; charset=utf-8',
				'Cache-Control': 'no-store',
				Connection: 'close',
			});
			res.end(renderCallbackPage(page));
		};

		if (req.method !== 'GET' || url.pathname !== REDIRECT_PATH) {
			respond(404, {
				title: 'Page not found',
				description: 'Return to your terminal to continue the sign-in.',
				connected: false,
			});
			return;
		}

		try {
			const code = readCallback(url.searchParams, expected);
			respond(
				200,
				{
					title: 'The n8n CLI received your approval',
					description: 'You can close this tab and return to your terminal.',
					connected: true,
				},
				() => resolveCode(code),
			);
		} catch (error) {
			respond(
				400,
				{
					title: 'Sign-in failed',
					description: 'Return to your terminal for details.',
					connected: false,
				},
				() => {
					// Any local page can call this port, so a foreign response must not end the sign-in.
					if (!(error instanceof CallbackMismatchError)) rejectCode(error);
				},
			);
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
			// A browser can open a connection and not use it. It would keep the process running.
			server.closeAllConnections();
		},
	};
}
