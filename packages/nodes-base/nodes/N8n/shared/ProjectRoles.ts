import type { ILoadOptionsFunctions, INodeProperties, INodePropertyOptions } from 'n8n-workflow';
import { NodeApiError, requestPath } from 'n8n-workflow';

import { apiRequest } from './GenericFunctions';

interface Role {
	slug: string;
	displayName: string;
	description?: string | null;
	licensed?: boolean;
}

const SYSTEM_PROJECT_ROLES: INodePropertyOptions[] = [
	{
		name: 'Project Admin',
		value: 'project:admin',
		description: 'Full control of settings, members, workflows, credentials and executions',
	},
	{
		name: 'Project Editor',
		value: 'project:editor',
		description: 'Create, edit, and delete workflows, credentials, and executions',
	},
	{
		name: 'Project Viewer',
		value: 'project:viewer',
		description: 'Read-only access to workflows, credentials, and executions',
	},
];

const STATUS_CODES_WITHOUT_ROLE_LIST = ['403', '404'];

export async function getProjectRoles(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	let roles: { project?: Role[] };
	try {
		roles = await apiRequest.call(this, 'GET', requestPath`roles`, {});
	} catch (error) {
		if (
			error instanceof NodeApiError &&
			STATUS_CODES_WITHOUT_ROLE_LIST.includes(String(error.httpCode))
		) {
			return SYSTEM_PROJECT_ROLES;
		}
		throw error;
	}

	return (roles.project ?? [])
		.filter(({ slug, licensed }) => licensed !== false && slug !== 'project:personalOwner')
		.map(({ slug, displayName, description }) => ({
			name: displayName,
			value: slug,
			description: description ?? undefined,
		}))
		.sort((a, b) => a.name.localeCompare(b.name, 'en'));
}

export const projectRoleField: Partial<INodeProperties> = {
	displayName: 'Role Name or ID',
	type: 'options',
	typeOptions: { loadOptionsMethod: 'getProjectRoles' },
	default: 'project:viewer',
	description:
		'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
};
