import {
	SurfaceIdSchema,
	type SurfaceId,
	type TrustedSourceConfigLatest,
} from './trusted-source-config';

/** `none`: a source with nothing to discover, such as a SAML source. */
export type DiscoveryModeFacet = 'auto' | 'manual' | 'none';

export type TrustedSourceFacets = {
	discoveryMode: DiscoveryModeFacet;
	clientKind: 'registered' | 'virtual' | null;
	surfaces: SurfaceId[];
	identitySubject: TrustedSourceConfigLatest['identity']['subject'];
	linkByEmail: TrustedSourceConfigLatest['identity']['linkByEmail'];
	provisionPerson: TrustedSourceConfigLatest['identity']['provision']['person'];
	roleMappingMode: TrustedSourceConfigLatest['identity']['roleMapping']['mode'];
};

export type TrustedSourceTelemetryFacets = {
	discovery_mode: DiscoveryModeFacet;
	client_kind: 'registered' | 'virtual' | null;
	surfaces: SurfaceId[];
	identity_subject: TrustedSourceConfigLatest['identity']['subject'];
	link_by_email: TrustedSourceConfigLatest['identity']['linkByEmail'];
	provision_human: TrustedSourceConfigLatest['identity']['provision']['person'];
	provision_person: TrustedSourceConfigLatest['identity']['provision']['person'];
	role_mapping_mode: TrustedSourceConfigLatest['identity']['roleMapping']['mode'];
};

export function toTrustedSourceTelemetryFacets(
	facets: TrustedSourceFacets,
): TrustedSourceTelemetryFacets {
	return {
		discovery_mode: facets.discoveryMode,
		client_kind: facets.clientKind,
		surfaces: facets.surfaces,
		identity_subject: facets.identitySubject,
		link_by_email: facets.linkByEmail,
		// Deprecated key, still sent so reports built on it keep their data.
		provision_human: facets.provisionPerson,
		provision_person: facets.provisionPerson,
		role_mapping_mode: facets.roleMappingMode,
	};
}

export function trustedSourceFacetsOf(config: TrustedSourceConfigLatest): TrustedSourceFacets {
	const { authentication, identity, surfaces } = config;

	return {
		discoveryMode: authentication.type === 'oauth2' ? authentication.discovery.mode : 'none',
		clientKind: authentication.type === 'oauth2' ? (authentication.client?.kind ?? null) : null,
		surfaces: SurfaceIdSchema.options.filter((surface) => surfaces[surface] !== undefined),
		identitySubject: identity.subject,
		linkByEmail: identity.linkByEmail,
		provisionPerson: identity.provision.person,
		roleMappingMode: identity.roleMapping.mode,
	};
}
