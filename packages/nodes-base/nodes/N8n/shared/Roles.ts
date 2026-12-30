import {
	ALL_ROLES,
	GLOBAL_ADMIN_ROLE_SLUG,
	GLOBAL_CHAT_USER_ROLE_SLUG,
	GLOBAL_MEMBER_ROLE_SLUG,
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_EDITOR_ROLE_SLUG,
	PROJECT_OWNER_ROLE_SLUG,
	PROJECT_VIEWER_ROLE_SLUG,
	RESERVED_GLOBAL_ROLE_SLUGS,
} from '@n8n/permissions';
import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';
import { NodeApiError, requestPath } from 'n8n-workflow';

import { apiRequest } from './GenericFunctions';

interface Role {
	slug: string;
	displayName: string;
	description?: string | null;
	licensed?: boolean;
}

type RoleType = 'global' | 'project';

const ASSIGNABLE_SYSTEM_ROLE_SLUGS: Record<RoleType, string[]> = {
	global: [GLOBAL_ADMIN_ROLE_SLUG, GLOBAL_MEMBER_ROLE_SLUG, GLOBAL_CHAT_USER_ROLE_SLUG],
	project: [PROJECT_ADMIN_ROLE_SLUG, PROJECT_EDITOR_ROLE_SLUG, PROJECT_VIEWER_ROLE_SLUG],
};

const UNASSIGNABLE_ROLE_SLUGS: string[] = [...RESERVED_GLOBAL_ROLE_SLUGS, PROJECT_OWNER_ROLE_SLUG];

const STATUS_CODES_WITHOUT_ROLE_LIST = ['403', '404'];

const optionsOf = (roles: Role[]): INodePropertyOptions[] =>
	roles
		.map(({ slug, displayName, description }) => ({
			name: displayName,
			value: slug,
			description: description ?? undefined,
		}))
		.sort((a, b) => a.name.localeCompare(b.name, 'en'));

async function getRoles(
	context: ILoadOptionsFunctions,
	type: RoleType,
): Promise<INodePropertyOptions[]> {
	let roles: Partial<Record<RoleType, Role[]>>;
	try {
		roles = await apiRequest.call(context, 'GET', requestPath`roles`, {});
	} catch (error) {
		if (
			error instanceof NodeApiError &&
			STATUS_CODES_WITHOUT_ROLE_LIST.includes(String(error.httpCode))
		) {
			return optionsOf(
				ALL_ROLES[type].filter(({ slug }) => ASSIGNABLE_SYSTEM_ROLE_SLUGS[type].includes(slug)),
			);
		}
		throw error;
	}

	return optionsOf(
		(roles[type] ?? []).filter(
			({ slug, licensed }) => licensed !== false && !UNASSIGNABLE_ROLE_SLUGS.includes(slug),
		),
	);
}

export async function getGlobalRoles(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	return await getRoles(this, 'global');
}

export async function getProjectRoles(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	return await getRoles(this, 'project');
}
