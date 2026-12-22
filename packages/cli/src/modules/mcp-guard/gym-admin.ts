import { OperationalError, UnexpectedError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';

export class GymAdmin {
	private readonly baseUrl: string;

	constructor(baseUrl: string) {
		// Admin paths start with a slash. A trailing slash in the setting would double it.
		this.baseUrl = baseUrl.replace(/\/+$/, '');
	}

	private async call(method: string, path: string, body?: unknown): Promise<unknown> {
		const res = await fetch(this.baseUrl + path, {
			method,
			// The gym serves one connection at a time. A kept-open connection of ours would block the others.
			headers: { 'content-type': 'application/json', connection: 'close' },
			body: body === undefined ? undefined : JSON.stringify(body),
		}).catch((error: unknown) => {
			// Name the target and the cause. A bare "fetch failed" does not say which gym is down.
			const cause =
				error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
			throw new OperationalError(`gym ${method} ${this.baseUrl}${path} unreachable: ${cause}`);
		});
		const text = await res.text();
		// Do not put the request body in the error.
		if (!res.ok)
			throw new OperationalError(
				`gym ${method} ${path} failed: ${res.status} ${text.slice(0, 700)}`,
			);
		try {
			return JSON.parse(text);
		} catch {
			return text;
		}
	}

	async createTenant(tenant: string): Promise<void> {
		const create = async () => {
			const adminToken = `guard-${tenant}-${Math.random().toString(36).slice(2)}-admin`;
			await this.call('PUT', `/_sim/v1/tenants/${tenant}`, { admin_token: adminToken });
		};
		try {
			await create();
		} catch (error) {
			// The tenant exists from an earlier server run. The guard's memory of it is gone.
			// Start it again, so the gym data matches the guard's seeded set.
			if (!(error instanceof Error) || !error.message.includes(' 409 ')) throw error;
			// Not `deleteTenant`: a subclass counts holders there, and this caller still needs the tenant.
			await this.call('DELETE', `/_sim/v1/tenants/${tenant}`);
			await create();
		}
	}

	// Issues a credential for one service of the gym and returns its data, such as the token and the ids of the tenant.
	async issueCredentialData(
		tenant: string,
		service: string,
		kind: string,
	): Promise<Record<string, unknown>> {
		const res = await this.call('POST', `/_sim/v1/tenants/${tenant}/credentials`, {
			credential: kind,
			service,
		});
		const data = dig(res, ['credential', 'data']);
		if (!isRecord(data)) throw new UnexpectedError('gym credential has no data');
		return data;
	}

	// Issues a bearer for the gym MCP of one service. The field names where the bearer sits. A dot separates nested keys.
	async issueMcpCredential(
		tenant: string,
		service: string,
		kind: string,
		field: string,
	): Promise<string> {
		const data = await this.issueCredentialData(tenant, service, kind);
		const token = dig(data, field.split('.'));
		if (typeof token !== 'string') throw new UnexpectedError(`gym credential has no ${field}`);
		return token;
	}

	async seed(tenant: string, overlay: unknown): Promise<unknown> {
		return await this.call('POST', `/_sim/v1/tenants/${tenant}/seed`, overlay);
	}

	// An admin event of the gym, such as `append_blocks`.
	async event(tenant: string, event: unknown): Promise<void> {
		await this.call('POST', `/_sim/v1/tenants/${tenant}/events`, event);
	}

	// Maps the refs of the seed to the native ids that the gym made, such as `person:42` to `user:100000002`.
	async refs(tenant: string): Promise<Record<string, string>> {
		const res = await this.call('GET', `/_sim/v1/tenants/${tenant}/refs`);
		const refs = isRecord(res) && isRecord(res.refs) ? res.refs : {};
		return Object.fromEntries(
			Object.entries(refs).flatMap(([ref, id]) => (typeof id === 'string' ? [[ref, id]] : [])),
		);
	}

	async tenantExists(tenant: string): Promise<boolean> {
		try {
			await this.call('GET', `/_sim/v1/tenants/${tenant}`);
			return true;
		} catch (error) {
			if (error instanceof Error && error.message.includes(' 404 ')) return false;
			throw error;
		}
	}

	/** Changes when the guard forgets a tenant. A run made before the change has a stale credential. */
	tenantEpoch(_tenant: string): number {
		return 0;
	}

	/** Drops what the guard remembers of a tenant that the gym lost. The gym keeps nothing here. */
	forgetTenant(_tenant: string): void {}

	async deleteTenant(tenant: string): Promise<void> {
		await this.call('DELETE', `/_sim/v1/tenants/${tenant}`);
	}
}

function dig(v: unknown, path: string[]): unknown {
	let cur = v;
	for (const k of path) {
		if (!isRecord(cur)) return undefined;
		cur = cur[k];
	}
	return cur;
}
