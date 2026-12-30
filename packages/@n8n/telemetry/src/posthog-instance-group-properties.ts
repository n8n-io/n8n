import { z } from 'zod/v4';

/**
 * Properties of the instance group in the new PostHog projects, one canonical name per fact.
 *
 * Only properties that feature flags or cohorts filter on are listed. Parsing drops any other key
 * without an error, and fails on a value of the wrong type, which the writer logs. `partial()` lets
 * the writer leave out a fact it does not know. The legacy project keeps its old keys and is not
 * checked against this schema.
 *
 * n8n core is the only writer of these keys. hooks-api sends no instance group properties to the
 * new projects, so that two writers never send the same fact under two names or with two values.
 */
export const posthogInstanceGroupPropertiesSchema = z
	.object({
		n8n_deployment_type: z
			.string()
			.describe('Deployment type of the instance, such as `default` or `cloud`'),
		n8n_host: z.string().describe('Host name of the instance, from `N8N_HOST`'), // Prefer targeting an instance by its ID (`$group_key`): the host can change w/ a custom domain
		version_cli: z.string().describe('n8n version the instance runs, such as `2.3.1`'),
		instance_created_at: z.iso.datetime().describe('When the instance was created, ISO 8601'),
		license_plan_name: z
			.string()
			.describe(
				'License plan of the instance, such as `Community` or `Enterprise`. Updates only when the instance restarts',
			),
	})
	.partial();

export type PosthogInstanceGroupProperties = z.infer<typeof posthogInstanceGroupPropertiesSchema>;
