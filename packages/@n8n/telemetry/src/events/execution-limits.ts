import { EXECUTION_LIMIT_PERIOD_UNITS } from '@n8n/api-types';
import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';
import { publicApiFields } from '../schemas';

const policySaveAction = z.enum(['created', 'updated', 'duplicated', 'deleted']);

export const EXECUTION_LIMITS_TELEMETRY = defineTelemetryEvents({
	USER_SAVED_EXECUTION_LIMIT_POLICY: {
		name: 'User saved execution limit policy',
		description:
			'A user created, changed, duplicated or deleted an execution limit policy: a shared (named) policy, the own limits of one project, or the instance limit. Fires once per save after it commits, also when the values did not change. Giving a project a shared policy also fires a deleted event for each own limit that it replaces. The instance limit always exists, so its action is always updated. Removing own limits that a project does not have does not fire. Writes that n8n makes on its own, such as a project delete, do not fire. Never carries policy or project names.',
		properties: z.object({
			user_id: z.string(),
			action: policySaveAction,
			policy_scope: z
				.enum(['shared', 'project', 'instance'])
				.describe(
					"'shared' is a named policy for many projects, 'project' the own limits of one project, 'instance' the limit on all runs of the instance",
				),
			policy_id: z
				.string()
				.nullable()
				.describe(
					'The shared policy id. Null for the own limits of a project and the instance limit',
				),
			period_unit: z.enum(EXECUTION_LIMIT_PERIOD_UNITS),
			max_executions: z.number().nullable().describe('Null when the policy has no maximum'),
			project_count: z
				.number()
				.nullable()
				.describe(
					'The projects that use the policy after the save. Always 0 for a delete, because a used policy cannot be deleted. Null for the instance limit',
				),
			...publicApiFields.shape,
		}),
	},
	USER_UPDATED_EXECUTION_LIMIT_POLICY_ASSIGNMENTS: {
		name: 'User updated execution limit policy assignments',
		description:
			'A user gave a shared execution limit policy to projects or to a scope, or removed it. Fires once per request after it commits. Removing the policy of a scope that has none does not fire. Replacing the shared policy of a project, by another policy or by own limits, fires an unassigned event for each policy that goes away. The default policy for new projects that n8n gives to a new project does not fire. Never carries policy or project names.',
		properties: z.object({
			user_id: z.string(),
			action: z.enum(['assigned', 'unassigned']),
			target: z
				.enum(['projects', 'newProjects', 'personalProjects'])
				.describe(
					"'projects' is a list of team projects. 'newProjects' and 'personalProjects' are scopes: the default for new team projects, and the policy of every personal project",
				),
			policy_id: z.string().describe('For an unassign from a scope, the policy that the scope had'),
			project_count: z
				.number()
				.nullable()
				.describe('The project ids in the request. Null when the target is a scope'),
			...publicApiFields.shape,
		}),
	},
	USER_OPENED_EXECUTION_LIMIT_POLICIES_PAGE: {
		name: 'User opened execution limit policies page',
		description:
			'A user opened the Workflow limits page and the list of shared execution limit policies loaded. Fires once per visit, after the first page loads. Does not fire when the list does not load, or when the project policies UI is off. Never carries policy names.',
		properties: z.object({
			policy_count: z
				.number()
				.describe(
					'Shared policies in the first page, not the total. A page has at most 100 policies',
				),
		}),
	},
	USER_SAW_EXECUTION_LIMIT_POLICY_ERROR: {
		name: 'User saw execution limit policy error',
		description:
			'A user saw an error on a field of the shared execution limit policy form, because the server rejected a create, an edit or a duplicate of the policy. Fires once per rejected save that shows a field error. Does not fire for other errors. Never carries policy names.',
		properties: z.object({
			error: z
				.enum(['above_instance_limit', 'name_taken'])
				.describe(
					"'above_instance_limit' when the maximum is above the instance limit. 'name_taken' when another policy has the name",
				),
			action: policySaveAction
				.exclude(['deleted'])
				.describe(
					'The save that failed. Uses the action values of User saved execution limit policy',
				),
		}),
	},
});
