/** Stops the calls of the editor to api.n8n.io. Other external hosts stay reachable. */
export const DISABLE_CATALOG_AND_VERSION_CHECKS_ENV = {
	// The catalog of verified nodes is 38 MB of JSON, and each page load gets all of it.
	N8N_VERIFIED_PACKAGES_ENABLED: 'false',
	N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
	N8N_VERSION_NOTIFICATIONS_WHATS_NEW_ENABLED: 'false',
};
