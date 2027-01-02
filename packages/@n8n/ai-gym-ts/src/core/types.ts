import type { ProviderManifest } from './provider';

/** The request options that n8n gives to the Gym. Only these fields are read. */
export interface GymRequest {
	method?: string;
	/** An absolute URL, with the query. */
	url?: string;
	headers?: Record<string, unknown>;
	/** An object (JSON, or a form when the content type says so), a string or a Buffer. */
	body?: unknown;
}

export interface GymResponse {
	statusCode: number;
	headers: Record<string, string>;
	body: unknown;
}

/**
 * A token that a tenant accepts, and the way to send it. The fields follow the reference Gym, so n8n
 * signs a request for each Gym in the same way.
 */
export interface CredentialResult {
	service: string;
	token: string;
	/** The sign-in type. Without it, n8n sends the token in `header`, after `prefix`. */
	type?: 'header' | 'basic' | 'query';
	header?: string;
	prefix?: string;
	/** For basic auth: the user name to send with the token. */
	username?: string;
	/** For query auth: the query parameter that carries the token. */
	param?: string;
	signing_secret?: string;
	[key: string]: unknown;
}

export interface ManifestVendor {
	slug: string;
	hosts: string[];
}

export interface GymManifest {
	vendors: ManifestVendor[];
	providers: ProviderManifest[];
}

export type GymEventOutcome = 'success' | 'failure';

/** One entry of the event log of a tenant. A subset of the `MonitorEvent` of the reference Gym. */
export interface GymEvent {
	seq: number;
	ts: string;
	service: string;
	tenant: string;
	kind: 'request' | 'state_change' | 'admin';
	type: string;
	outcome: GymEventOutcome;
	request?: { method: string; host: string; path: string; status: number; error?: string };
	entity?: { type: string; id: string };
}

export interface GymLimits {
	/** Records that one tenant can hold. A write past this limit gets status 507. */
	maxRecordsPerTenant: number;
	/**
	 * Bytes of records that one tenant can hold: for each record, the UTF-8 bytes of its key and
	 * of its JSON form. A write past this limit gets status 507. `Infinity` turns the limit off.
	 * The seed records of a service count, but always fit.
	 */
	maxBytesPerTenant: number;
	/**
	 * Bytes of records that all tenants of the Gym can hold together, counted as for
	 * `maxBytesPerTenant`. A write past this limit gets status 507 in each tenant. `Infinity`
	 * turns the limit off.
	 */
	maxBytes: number;
	/** Bytes of a request body. A larger body gets status 413. */
	maxBodyBytes: number;
	/** Tenants that one Gym can hold. */
	maxTenants: number;
	/**
	 * Objects and arrays that a JSON body can nest, the outer one included. A deeper body is
	 * invalid JSON: Slack answers `invalid_json` and the MCP server a parse error.
	 */
	maxJsonDepth: number;
	/** UTF-8 bytes of the text of a Slack message. A longer text gets `msg_too_long`. */
	maxSlackMessageBytes: number;
	/** UTF-8 bytes of the title of a Linear issue. */
	maxLinearTitleBytes: number;
	/** UTF-8 bytes of the description of a Linear issue. */
	maxLinearDescriptionBytes: number;
	/** UTF-8 bytes of the body of a Linear comment. */
	maxLinearCommentBodyBytes: number;
}

const MIB = 1_048_576;

/**
 * The reference Gym shares a pool of 131,072 blocks of 256 bytes (32 MiB) between its tenants. This
 * Gym has the same total, and gives each tenant a quarter of it, so one full tenant does not
 * stop the others. Linear descriptions and comments can be longer than in the reference Gym.
 */
export const DEFAULT_LIMITS: Readonly<GymLimits> = Object.freeze({
	maxRecordsPerTenant: 65_536,
	maxBytesPerTenant: 8 * MIB,
	maxBytes: 32 * MIB,
	maxBodyBytes: MIB,
	maxTenants: 4_096,
	maxJsonDepth: 32,
	maxSlackMessageBytes: 8_192,
	maxLinearTitleBytes: 512,
	maxLinearDescriptionBytes: 16_384,
	maxLinearCommentBodyBytes: 16_384,
});
