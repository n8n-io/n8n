import type { CreatedProjectPublicDto, CreateProjectPublicDto } from '@n8n/api-types';
import type { AssignableProjectRole, Role, Scope } from '@n8n/permissions';

import type { IRestApiContext, PublicApiContext } from '../types';
import { getFullApiResponse, makePublicApiRequest, makeRestApiRequest } from '../utils';
import type { IUserResponse } from './users';

export const ProjectTypes = {
	Personal: 'personal',
	Team: 'team',
	Public: 'public',
} as const;

type ProjectTypeKeys = typeof ProjectTypes;

export type ProjectType = ProjectTypeKeys[keyof ProjectTypeKeys];
export type ProjectRelation = Pick<IUserResponse, 'id' | 'email' | 'firstName' | 'lastName'> & {
	role: string;
	/** `service` for a service account. It has no email, and its name is in `firstName`. */
	kind?: 'person' | 'service';
};
/**
 * A user who reaches the project through a global role rather than a project
 * relation. The backend sends these next to `relations`; they are never part of
 * the membership the settings form edits.
 */
export type ProjectImplicitMember = Pick<
	IUserResponse,
	'id' | 'email' | 'firstName' | 'lastName'
> & {
	globalRole: { slug: string; displayName: string };
};
export type ProjectSharingData = {
	id: string;
	name: string | null;
	icon: { type: 'emoji'; value: string } | { type: 'icon'; value: string } | null;
	type: ProjectType;
	description?: string | null;
	/** Set on personal projects only: the kind of account that owns the project. */
	accountKind?: 'person' | 'service';
	/** Set for a service account only: the project that the account acts for. */
	accountProject?: { id: string; name: string };
	createdAt: string;
	updatedAt: string;
};
export type Project = ProjectSharingData & {
	relations: ProjectRelation[];
	implicitMembers?: ProjectImplicitMember[];
	scopes: Scope[];
	customTelemetryTags?: Array<{ key: string; value: string }>;
	/** Null on older team projects that predate creator tracking. */
	creatorId?: string | null;
	rolesManaged: boolean;
};
export type ProjectListItem = ProjectSharingData & {
	role: Role['slug'];
	scopes?: Scope[];
};

export const getProject = async (context: IRestApiContext, id: string): Promise<Project> => {
	return await makeRestApiRequest(context, 'GET', `/projects/${id}`);
};

export const searchProjects = async (
	context: IRestApiContext,
	params: {
		search?: string;
		take?: number;
		skip?: number;
		type?: 'personal' | 'team';
		activated?: boolean;
	},
): Promise<{ count: number; data: ProjectListItem[] }> => {
	return await getFullApiResponse<ProjectListItem[]>(context, 'GET', '/projects', params);
};

export const addProjectMembers = async (
	context: IRestApiContext,
	projectId: string,
	relations: Array<{ userId: string; role: AssignableProjectRole }>,
): Promise<void> => {
	await makeRestApiRequest(context, 'POST', `/projects/${projectId}/users`, { relations });
};

/** Creates a team project through the public API, which accepts the project id. */
export async function createPublicProject(
	context: PublicApiContext,
	data: CreateProjectPublicDto,
): Promise<CreatedProjectPublicDto> {
	return await makePublicApiRequest(context, 'POST', '/projects', data);
}
