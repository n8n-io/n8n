import { createHash } from 'node:crypto';

import {
	isSharedService,
	type PublishingServiceName,
	type ServiceName,
	servicePort,
	servicePorts,
	type Topology,
} from '../config/env-yaml';
import { loadGlobalConfig, sharedServicePorts } from '../config/global-config';

/** Postgres truncates longer identifiers. */
const MAX_IDENTIFIER_LENGTH = 63;

function identifier(name: string): string {
	const clean = name.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
	if (clean.length <= MAX_IDENTIFIER_LENGTH) return clean;
	const hash = createHash('sha256').update(clean).digest('hex').slice(0, 8);
	return `${clean.slice(0, MAX_IDENTIFIER_LENGTH - hash.length - 1)}_${hash}`;
}

/**
 * The database of an instance in the shared Postgres. `instanceKey` is the
 * environment name, then `_<id>` for an instance after the first. Names and ids
 * have no `_`, so two instances never get the same name.
 */
export function sharedDatabase(instanceKey: string): string {
	return identifier(`n8n_${instanceKey}`);
}

/** The engine v2 database of an instance in the shared Postgres. */
export function sharedEngineDatabase(instanceKey: string): string {
	return identifier(`engine_${instanceKey}`);
}

/** The Bull prefix and the n8n key prefix of an instance in the shared Redis. */
export function sharedRedisPrefixes(instanceKey: string): { bull: string; n8n: string } {
	return { bull: `bull_${instanceKey}`, n8n: `n8n_${instanceKey}` };
}

/** The host port of a service: the shared port for a shared service, the slot port otherwise. */
export function hostPort(topology: Topology, service: PublishingServiceName): number {
	if (isSharedService(topology, service)) return sharedServicePorts(loadGlobalConfig())[service];
	return servicePort(topology, service);
}

/** Every host port of a service. */
export function hostPorts(topology: Topology, service: ServiceName): number[] {
	return isSharedService(topology, service)
		? [hostPort(topology, service)]
		: servicePorts(topology, service);
}
