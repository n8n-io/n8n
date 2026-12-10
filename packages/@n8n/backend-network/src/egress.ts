/**
 * Egress entry point (`@n8n/backend-network/egress`).
 *
 * DI-free like `./transport`, but unlike it this subpath depends on
 * `n8n-workflow` (types) and `@n8n/utils`: it exposes the passthrough filter
 * singleton so DI-less consumers can detect "no egress policy configured" by
 * object identity, and `egressFilteredSocket`, which opens a TCP socket only to
 * a host that a given egress filter allows.
 */
export { passthroughEgressFilter } from './ssrf/passthrough-egress-filter';
export { egressFilteredSocket } from './ssrf/egress-filtered-socket';
export type { EgressFilteredSocketOptions } from './ssrf/egress-filtered-socket';
