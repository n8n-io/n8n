import type { Logger } from '@n8n/backend-common';
import { OperationalError } from '@n8n/errors';

import type { AgentSimulationGymTenant, GymRequest, GymResponse } from './agent-simulation-gym';

/** What a tenant gives n8n to sign its requests. */
export interface GymCredential {
	token?: unknown;
	access_token?: unknown;
	accessToken?: unknown;
	/** The sign-in type: `basic`, `query`, or a header when it is not set. */
	type?: unknown;
	header?: unknown;
	prefix?: unknown;
	username?: unknown;
	param?: unknown;
	signing_secret?: unknown;
}

/** The part of a tenant of an in-process Gym that a test chat uses. */
export interface InProcessGymTenant {
	readonly id: string;
	exportJson?(): Promise<{ json: string }>;
	mintCredential(service: string): Promise<GymCredential>;
	requestHandler(options: {
		services: string[];
	}): (request: GymRequest) => Promise<GymResponse | undefined>;
	destroy(): Promise<unknown>;
}

const HEADER_NAME = /^[a-z0-9-]+$/i;

/**
 * A test chat world on a tenant of an in-process Gym. `isRefused` names the URLs that a tool must
 * get no reply from, for example the management routes of the Gym. A redirect to such a URL gets
 * no reply either. It is required, so a module cannot leave the management routes open.
 */
export class InProcessGymTenantAdapter implements AgentSimulationGymTenant {
	private closed = false;

	private readonly credentials = new Map<string, Promise<GymCredential>>();

	private readonly handlers = new Map<string, ReturnType<InProcessGymTenant['requestHandler']>>();

	constructor(
		private readonly tenant: InProcessGymTenant,
		private readonly isRefused: (url: string) => boolean,
		private readonly logger: Logger,
	) {}

	get id(): string {
		return this.tenant.id;
	}

	async handle(
		vendor: string,
		request: GymRequest,
		options?: { signal?: AbortSignal },
	): Promise<GymResponse | undefined> {
		if (this.isRefused(request.url)) return undefined;
		const credential = await this.credential(vendor);
		// The Gym applies a request in one step that cannot stop. So a request that was stopped, or
		// that timed out, must not start that step: it could change the tenant after n8n gave up.
		if (options?.signal?.aborted) {
			throw new OperationalError('The request to the AI Gym was stopped.');
		}
		// close() can run while the credential is minted. The tenant is then destroyed.
		if (this.closed) throw new OperationalError('The AI Gym tenant is closed.');
		let handler = this.handlers.get(vendor);
		if (!handler) {
			handler = this.tenant.requestHandler({ services: [vendor] });
			this.handlers.set(vendor, handler);
		}
		const response = await handler({
			method: request.method,
			...signedRequest(request, credential),
			body: request.body,
		});
		return response && this.redirectsToRefused(response, request.url) ? undefined : response;
	}

	async signingSecret(vendor: string): Promise<string | undefined> {
		const secret = (await this.credential(vendor)).signing_secret;
		return typeof secret === 'string' && secret ? secret : undefined;
	}

	/** `undefined` when the tenant cannot export its state. */
	async export(): Promise<string | undefined> {
		if (this.closed) throw new OperationalError('The AI Gym tenant is closed.');
		return this.tenant.exportJson ? (await this.tenant.exportJson()).json : undefined;
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		await this.tenant.destroy();
	}

	/** One credential for each vendor. The tenant accepts only a credential that it minted. */
	private async credential(vendor: string): Promise<GymCredential> {
		let credential = this.credentials.get(vendor);
		if (!credential) {
			credential = this.tenant.mintCredential(vendor).then(
				(minted) => {
					this.warnIfUnsigned(vendor, minted);
					return minted;
				},
				(error: unknown) => {
					// A later request can try again.
					this.credentials.delete(vendor);
					throw error;
				},
			);
			this.credentials.set(vendor, credential);
		}
		return await credential;
	}

	/**
	 * Basic auth cannot carry a user name with a colon (RFC 7617), so the requests to the vendor
	 * go out without auth and the Gym refuses them. Log it once, when the credential is minted.
	 */
	private warnIfUnsigned(vendor: string, credential: GymCredential) {
		if (credential.type !== 'basic' || typeof credential.username !== 'string') return;
		if (!credential.username.includes(':')) return;
		this.logger.warn(
			'[SafeTesting] The AI Gym gave a basic auth user name with a colon. Requests to the vendor go out without auth.',
			{ vendor, tenant: this.tenant.id },
		);
	}

	/** A reply of the Gym must not send the tool to a URL that the tool cannot ask for. */
	private redirectsToRefused(response: GymResponse, requestUrl: string): boolean {
		if (response.statusCode < 300 || response.statusCode >= 400) return false;
		const location = Object.entries(response.headers).find(
			([name]) => name.toLowerCase() === 'location',
		)?.[1];
		if (typeof location !== 'string' || location === '') return false;
		try {
			return this.isRefused(new URL(location, requestUrl).href);
		} catch {
			return true;
		}
	}
}

/**
 * The request arrives without auth: n8n removes it before the world sees the request. The token
 * that the tenant minted goes where the sign-in type of the vendor puts it: a header, basic auth
 * or a query parameter. The Gym reads it from the same place.
 */
function signedRequest(
	request: GymRequest,
	credential: GymCredential,
): { url: string; headers: Record<string, string> } {
	const token = [credential.token, credential.access_token, credential.accessToken].find(
		(value): value is string => typeof value === 'string' && value !== '',
	);
	const { url } = request;
	if (!token) return { url, headers: { ...request.headers } };
	if (credential.type === 'query' && typeof credential.param === 'string' && credential.param) {
		return { url: withQueryParam(url, credential.param, token), headers: { ...request.headers } };
	}
	if (credential.type === 'basic' && typeof credential.username === 'string') {
		// RFC 7617: a user ID with a colon cannot be sent.
		if (credential.username.includes(':')) return { url, headers: { ...request.headers } };
		const encoded = Buffer.from(`${credential.username}:${token}`, 'utf8').toString('base64');
		return { url, headers: withHeader(request.headers, 'authorization', `Basic ${encoded}`) };
	}
	const name =
		typeof credential.header === 'string' && HEADER_NAME.test(credential.header)
			? credential.header.toLowerCase()
			: 'authorization';
	const defaultPrefix = name === 'authorization' ? 'Bearer ' : '';
	const prefix = typeof credential.prefix === 'string' ? credential.prefix : defaultPrefix;
	return { url, headers: withHeader(request.headers, name, `${prefix}${token}`) };
}

/** Sets one query parameter. The other parameters stay as written. */
function withQueryParam(url: string, name: string, value: string): string {
	let signed: URL;
	try {
		signed = new URL(url);
	} catch {
		// The Gym answers no URL that does not parse, so there is nothing to sign.
		return url;
	}
	signed.searchParams.set(name, value);
	return signed.href;
}

/** Sets a header and removes each header of the same name in another case. */
function withHeader(
	headers: Record<string, string> | undefined,
	name: string,
	value: string,
): Record<string, string> {
	const signed: Record<string, string> = {};
	for (const [key, existing] of Object.entries(headers ?? {})) {
		if (key.toLowerCase() !== name) signed[key] = existing;
	}
	signed[name] = value;
	return signed;
}
