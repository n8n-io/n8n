import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import pc from 'picocolors';
import { parse, stringify } from 'yaml';
import { z } from 'zod/v3';

import { RigError } from '../errors';

export const ENV_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const PROFILE_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
export const LICENSE_NAME_PATTERN = PROFILE_NAME_PATTERN;

const serviceSchema = (defaultPort: number) =>
	z
		.object({
			image: z.string().default('auto'),
			port: z.number().int().min(1).max(65535).default(defaultPort),
		})
		.strict()
		.default({});

export const languageSchema = z.enum(['js', 'python']);
export type Language = z.infer<typeof languageSchema>;

export const engineModeSchema = z.enum(['off', 'in-process', 'remote']);
export type EngineMode = z.infer<typeof engineModeSchema>;

export const TUNNEL_METRICS_PORT = 20241;
export const MAX_SLOT = 49;
/** More webhook ports would reach the n8n ports of the next slot from the second row of slots. */
export const MAX_WEBHOOKS = 2;
/** The environment name that the shared services use for their compose project and containers. */
export const SHARED_SERVICES_NAME = 'shared';
/** Below the Postgres and Redis ports of slot 0, so no slot reaches them. */
export const SHARED_POSTGRES_PORT = 5431;
export const SHARED_REDIS_PORT = 6378;

/**
 * A public HTTPS URL through a Cloudflare tunnel. `tunnel: cloudflare` is the
 * short form of `tunnel: { provider: cloudflare }`. Without `hostname`, rig
 * starts a quick tunnel with a random `trycloudflare.com` URL. With `hostname`,
 * rig runs the named tunnel of `CLOUDFLARE_TUNNEL_TOKEN` in secrets.env.
 */
const tunnelSchema = z.preprocess(
	(value) => (typeof value === 'string' ? { provider: value } : value),
	z
		.object({
			provider: z.enum(['off', 'cloudflare']).default('off'),
			/** The main that the tunnel exposes. */
			target: z
				.string()
				.regex(/^main-[1-9]\d*$/, 'use a main, for example main-1')
				.default('main-1'),
			hostname: z
				.string()
				.regex(/^[a-z0-9.-]+$/i, 'use a hostname without a scheme, for example n8n.example.com')
				.optional(),
			image: z.string().default('auto'),
			metricsPort: z.number().int().min(1).max(65535).default(TUNNEL_METRICS_PORT),
		})
		.strict()
		.default({}),
);

export type TunnelConfig = z.infer<typeof tunnelSchema>;

export const MAILPIT_SMTP_PORT = 1025;
export const MAILPIT_UI_PORT = 8025;

/**
 * A local mail server that catches every email of n8n. `mail: mailpit` is the
 * short form of `mail: { provider: mailpit }`. rig points the SMTP settings of
 * n8n at it. The Mailpit UI shows the emails.
 */
const mailSchema = z.preprocess(
	(value) => (typeof value === 'string' ? { provider: value } : value),
	z
		.object({
			provider: z.enum(['off', 'mailpit']).default('off'),
			image: z.string().default('auto'),
			smtpPort: z.number().int().min(1).max(65535).default(MAILPIT_SMTP_PORT),
			uiPort: z.number().int().min(1).max(65535).default(MAILPIT_UI_PORT),
		})
		.strict()
		.default({}),
);

export type MailConfig = z.infer<typeof mailSchema>;

export const CODE_SANDBOX_VERSION = '1.19.0';
export const CODE_SANDBOX_API_PORT = 8090;

/**
 * A local sandbox service that runs the Code nodes of n8n instead of the task
 * runners. `codeSandbox: local` is the short form of
 * `codeSandbox: { provider: local }`. `version` is the tag of the sandbox
 * service images.
 */
const codeSandboxSchema = z.preprocess(
	(value) => (typeof value === 'string' ? { provider: value } : value),
	z
		.object({
			provider: z.enum(['off', 'local']).default('off'),
			version: z.string().default(CODE_SANDBOX_VERSION),
			port: z.number().int().min(1).max(65535).default(CODE_SANDBOX_API_PORT),
		})
		.strict()
		.default({}),
);

export type CodeSandboxConfig = z.infer<typeof codeSandboxSchema>;

export const topologySchema = z
	.object({
		name: z.string().regex(ENV_NAME_PATTERN, 'use lowercase letters, digits, and dashes'),
		/** `auto`: the checkout of the current directory, then the checkout of rig. `repo:<path>`: that checkout. */
		source: z
			.union([z.literal('auto'), z.string().regex(/^repo:.+/, 'use auto or repo:<path>')])
			.default('auto'),
		db: z.enum(['sqlite', 'postgres']).default('sqlite'),
		queue: z.boolean().default(false),
		mains: z.number().int().min(1).max(10).default(1),
		workers: z.number().int().min(0).max(10).default(0),
		/** `n8n webhook` processes. They need queue mode. */
		webhooks: z.number().int().min(0).max(MAX_WEBHOOKS).default(0),
		runners: z
			.object({
				mode: z.enum(['internal', 'external']).default('external'),
				/** `launcher`: one launcher per process starts the runners. `direct`: rig runs each runner itself. */
				via: z.enum(['launcher', 'direct']).default('launcher'),
				languages: z.array(languageSchema).min(1).default(['js', 'python']),
			})
			.strict()
			.default({}),
		engine: engineModeSchema.default('off'),
		/** With `engine: remote`: mutual TLS between the main and the engine, with certificates from rig. */
		engineTls: z.boolean().default(false),
		tunnel: tunnelSchema,
		mail: mailSchema,
		codeSandbox: codeSandboxSchema,
		/** The mains create the owner of n8n at start. The credentials are in secrets.env. */
		owner: z.boolean().default(false),
		/**
		 * Port slot, so environments with different slots can run at the same time.
		 * Slots 0 to 24 move the n8n ports by 1000 * k, and slots 25 to 49 by
		 * 1000 * (k - 25) + 772. The engine HTTP port moves by 10 * k, and the
		 * service ports by k.
		 */
		slot: z.number().int().min(0).max(MAX_SLOT).default(0),
		/** Profiles from ~/.config/rig/profiles, in layer order. A later profile wins. */
		profiles: z
			.array(z.string().regex(PROFILE_NAME_PATTERN, 'use lowercase letters, digits, - and _'))
			.default([]),
		/** A license from ~/.config/rig/licenses. It sits between the global secrets and the profiles. */
		license: z
			.string()
			.regex(LICENSE_NAME_PATTERN, 'use lowercase letters, digits, - and _')
			.optional(),
		/**
		 * `shared`: one Postgres and one Redis serve every shared environment, with
		 * a database and key prefixes for each instance. `services: shared` is the
		 * short form of `services: { mode: shared }`. The image and port of each
		 * service apply only to `dedicated`.
		 */
		services: z.preprocess(
			(value) => (typeof value === 'string' ? { mode: value } : value),
			z
				.object({
					mode: z.enum(['dedicated', 'shared']).default('dedicated'),
					postgres: serviceSchema(5432),
					redis: serviceSchema(6379),
				})
				.strict()
				.default({}),
		),
	})
	.strict();

export type Topology = z.infer<typeof topologySchema>;
export type TopologyInput = z.input<typeof topologySchema>;

export function parseTopology(input: unknown, file = 'env.yaml'): Topology {
	const result = topologySchema.safeParse(input);
	if (result.success) return result.data;

	const issue = result.error.issues[0];
	const path = issue.path.length > 0 ? issue.path.join('.') : '(root)';
	throw new RigError(`Invalid ${file} at "${path}": ${issue.message}`);
}

interface UnknownKey {
	path: Array<string | number>;
	value: unknown;
}

/** Keys that a newer rig wrote and this checkout does not know, by env.yaml file. */
const unknownKeysByFile = new Map<string, UnknownKey[]>();

function valueAt(raw: unknown, path: Array<string | number>): unknown {
	let value = raw;
	for (const key of path) {
		if (value === null || typeof value !== 'object') return undefined;
		value = (value as Record<string | number, unknown>)[key];
	}
	return value;
}

/** Takes the unknown keys out of `raw`, or returns undefined when an issue is not an unknown key. */
function takeUnknownKeys(raw: unknown, error: z.ZodError): UnknownKey[] | undefined {
	const found: UnknownKey[] = [];
	for (const issue of error.issues) {
		if (issue.code !== z.ZodIssueCode.unrecognized_keys) return undefined;
		const parent = valueAt(raw, issue.path) as Record<string, unknown>;
		for (const key of issue.keys) {
			found.push({ path: [...issue.path, key], value: parent[key] });
			delete parent[key];
		}
	}
	return found;
}

export function loadTopology(file: string): Topology {
	if (!existsSync(file)) throw new RigError(`Missing ${file}`);
	let raw: unknown;
	try {
		raw = parse(readFileSync(file, 'utf8'));
	} catch (error) {
		throw new RigError(
			`Cannot parse ${file}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	const result = topologySchema.safeParse(raw);
	const unknown = result.success ? [] : takeUnknownKeys(raw, result.error);
	if (!unknown) return parseTopology(raw, file);
	const keys = unknown.map(({ path }) => path.join('.')).join(', ');
	const warned = (unknownKeysByFile.get(file) ?? []).map(({ path }) => path.join('.')).join(', ');
	if (unknown.length > 0 && keys !== warned) {
		console.error(
			`${pc.yellow('!')} ${file} has keys that this rig checkout does not know: ${keys}. A newer rig wrote them. They have no effect here, and rig keeps them when it saves the file.`,
		);
	}
	unknownKeysByFile.set(file, unknown);
	return parseTopology(raw, file);
}

/** Makes the next save of `target` write the unknown keys that `source` had when it was loaded. */
export function copyUnknownKeys(source: string, target: string): void {
	const unknown = unknownKeysByFile.get(source);
	if (unknown) unknownKeysByFile.set(target, unknown);
}

/** Puts the unknown keys of the file back, where their parent object still exists. */
function withUnknownKeys(file: string, topology: Record<string, unknown>): unknown {
	const unknown = unknownKeysByFile.get(file) ?? [];
	if (unknown.length === 0) return topology;
	const copy = structuredClone(topology);
	for (const { path, value } of unknown) {
		const parent = valueAt(copy, path.slice(0, -1));
		if (parent !== null && typeof parent === 'object' && !Array.isArray(parent)) {
			(parent as Record<string | number, unknown>)[path[path.length - 1]] = value;
		}
	}
	return copy;
}

export function saveTopology(file: string, topology: Topology): void {
	const header =
		'# Topology of this rig environment. Run `rig status` after you change it.\n' +
		'# Reference: scripts/experimental/rig/README.md in the n8n repository.\n';
	// Older rig checkouts reject unknown keys. Omit owner, webhooks, and service mode at their defaults.
	const { mode, ...services } = topology.services;
	const saved = {
		...topology,
		owner: topology.owner || undefined,
		webhooks: topology.webhooks || undefined,
		services: mode === 'dedicated' ? services : topology.services,
	};
	writeFileSync(file, header + stringify(withUnknownKeys(file, saved)));
}

export type ServiceName =
	| 'postgres'
	| 'redis'
	| 'tunnel'
	| 'mailpit'
	| 'sandbox-api'
	| 'sandbox-runner';

/** Services the topology needs. */
export function requiredServices(topology: Topology): ServiceName[] {
	const services: ServiceName[] = [];
	if (topology.db === 'postgres') services.push('postgres');
	if (topology.queue || topology.engine === 'remote') services.push('redis');
	if (topology.tunnel.provider === 'cloudflare') services.push('tunnel');
	if (topology.mail.provider === 'mailpit') services.push('mailpit');
	if (topology.codeSandbox.provider === 'local') services.push('sandbox-api', 'sandbox-runner');
	return services;
}

export type SharedServiceName = 'postgres' | 'redis';

/** Whether the shared services serve this service of the topology. */
export function isSharedService(
	topology: Topology,
	service: ServiceName,
): service is SharedServiceName {
	return topology.services.mode === 'shared' && (service === 'postgres' || service === 'redis');
}

/** The services of the topology that the shared services serve. */
export function sharedServices(topology: Topology): SharedServiceName[] {
	return requiredServices(topology).filter((service) => isSharedService(topology, service));
}

/** The services of the topology that run in the compose project of the instance. */
export function dedicatedServices(topology: Topology): ServiceName[] {
	return requiredServices(topology).filter((service) => !isSharedService(topology, service));
}

/** A service that publishes a port on the host. The sandbox runner publishes none. */
export type PublishingServiceName = Exclude<ServiceName, 'sandbox-runner'>;

/**
 * The main host port of a service, with the slot. The tunnel publishes only
 * its metrics port. For Mailpit it is the SMTP port.
 */
export function servicePort(topology: Topology, service: PublishingServiceName): number {
	if (service === 'tunnel') return topology.tunnel.metricsPort + topology.slot;
	if (service === 'mailpit') return topology.mail.smtpPort + topology.slot;
	if (service === 'sandbox-api') return topology.codeSandbox.port + topology.slot;
	return topology.services[service].port + topology.slot;
}

/** The host port of the Mailpit UI and API, with the slot. */
export function mailpitUiPort(topology: Topology): number {
	return topology.mail.uiPort + topology.slot;
}

/** Every host port that a service publishes, with the slot. */
export function servicePorts(topology: Topology, service: ServiceName): number[] {
	if (service === 'sandbox-runner') return [];
	const ports = [servicePort(topology, service)];
	if (service === 'mailpit') ports.push(mailpitUiPort(topology));
	return ports;
}

export function describeTopology(topology: Topology): string {
	const parts = [
		topology.db,
		topology.queue ? 'queue' : 'regular',
		`${topology.mains} main${topology.mains > 1 ? 's' : ''}`,
	];
	if (topology.workers > 0) {
		parts.push(`${topology.workers} worker${topology.workers > 1 ? 's' : ''}`);
	}
	if (topology.webhooks > 0) {
		parts.push(`${topology.webhooks} webhook${topology.webhooks > 1 ? 's' : ''}`);
	}
	if (topology.codeSandbox.provider !== 'local') {
		parts.push(
			topology.runners.mode === 'external'
				? `runners: ${topology.runners.languages.join('+')} via ${topology.runners.via}`
				: 'runners: internal',
		);
	}
	if (topology.engine !== 'off') {
		parts.push(`engine: ${topology.engine}${topology.engineTls ? ' (TLS)' : ''}`);
	}
	if (topology.tunnel.provider === 'cloudflare') {
		parts.push(`tunnel: ${topology.tunnel.hostname ?? 'cloudflare quick tunnel'}`);
	}
	if (topology.mail.provider === 'mailpit') parts.push('mail: mailpit');
	if (sharedServices(topology).length > 0) parts.push('services: shared');
	if (topology.codeSandbox.provider === 'local') {
		parts.push(`code sandbox: local ${topology.codeSandbox.version}`);
	}
	if (topology.license) parts.push(`license: ${topology.license}`);
	if (topology.slot > 0) parts.push(`slot ${topology.slot}`);
	return parts.join(' · ');
}
