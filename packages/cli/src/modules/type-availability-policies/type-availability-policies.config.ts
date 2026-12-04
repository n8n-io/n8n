import { Config, Env } from '@n8n/config';

@Config
export class TypeAvailabilityPoliciesConfig {
	/**
	 * Whether the node and credential policies settings show the project policy pages. When
	 * `false`, admins see and edit only the instance policy. Project policies that already
	 * exist still apply.
	 */
	@Env('N8N_NODE_AND_CREDENTIAL_PROJECT_POLICIES_ENABLED')
	projectPoliciesEnabled: boolean = false;
}
