import type { InstanceTypeAccess } from './instance-type-access';

/**
 * Where a team project's access to one type comes from:
 * - `instance-lock`: the instance denies the type, and no project can change that.
 * - `project`: the project policy decides.
 * - `instance`: the project follows the instance result.
 */
export type TeamProjectTypeAccessSource = 'instance-lock' | 'project' | 'instance';

/** One team project's composed access to one type. */
export type TeamProjectTypeAccess = {
	projectId: string;
	access: 'allow' | 'deny';
	source: TeamProjectTypeAccessSource;
};

/**
 * Response of `GET /node-type-policies/project-access` and
 * `GET /credential-type-policies/project-access`. `projects` holds every team project and no
 * personal project.
 */
export type TypeProjectAccessResponse = {
	instance: InstanceTypeAccess;
	projects: TeamProjectTypeAccess[];
};
