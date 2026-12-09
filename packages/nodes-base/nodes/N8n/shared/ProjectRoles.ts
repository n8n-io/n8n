import {
	ALL_ROLES,
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_EDITOR_ROLE_SLUG,
	PROJECT_VIEWER_ROLE_SLUG,
} from '@n8n/permissions';
import type { ILoadOptionsFunctions, INodeProperties, INodePropertyOptions } from 'n8n-workflow';
import { NodeApiError, requestPath } from 'n8n-workflow';

import { apiRequest } from './GenericFunctions';

interface Role {
	slug: string;
	displayName: string;
	description?: string | null;
	licensed?: boolean;
}

const FALLBACK_PROJECT_ROLE_SLUGS: string[] = [
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_EDITOR_ROLE_SLUG,
	PROJECT_VIEWER_ROLE_SLUG,
];

const SYSTEM_PROJECT_ROLES: INodePropertyOptions[] = ALL_ROLES.project
	.filter(({ slug }) => FALLBACK_PROJECT_ROLE_SLUGS.includes(slug))
	.map(({ slug, displayName, description }) => ({
		name: displayName,
		value: slug,
		description: description ?? undefined,
	}))
	.sort((a, b) => a.name.localeCompare(b.name, 'en'));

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
