import {
	ALL_ROLES,
	CUSTOM_ROLE_SCOPE_WHITELIST,
	GLOBAL_ADMIN_ROLE_SLUG,
	GLOBAL_CHAT_USER_ROLE_SLUG,
	GLOBAL_MEMBER_ROLE_SLUG,
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_EDITOR_ROLE_SLUG,
	PROJECT_OWNER_ROLE_SLUG,
	PROJECT_VIEWER_ROLE_SLUG,
	RESERVED_GLOBAL_ROLE_SLUGS,
	scopeInformation,
} from '@n8n/permissions';
import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';
import { NodeApiError, requestPath } from 'n8n-workflow';

import { apiRequest } from './GenericFunctions';

interface Role {
	slug: string;
	displayName: string;
	description?: string | null;
	licensed?: boolean;
	systemRole?: boolean;
}

type RoleType = 'global' | 'project';

type RolesByType = Record<RoleType, Role[]>;

const ASSIGNABLE_SYSTEM_ROLE_SLUGS: string[] = [
	GLOBAL_ADMIN_ROLE_SLUG,
	GLOBAL_MEMBER_ROLE_SLUG,
	GLOBAL_CHAT_USER_ROLE_SLUG,
	PROJECT_ADMIN_ROLE_SLUG,
	PROJECT_EDITOR_ROLE_SLUG,
	PROJECT_VIEWER_ROLE_SLUG,
];

const UNASSIGNABLE_ROLE_SLUGS: string[] = [...RESERVED_GLOBAL_ROLE_SLUGS, PROJECT_OWNER_ROLE_SLUG];

const STATUS_CODES_WITHOUT_ROLE_LIST = ['403', '404'];

const SCOPE_DESCRIPTIONS = new Map(
	Object.entries(scopeInformation).map(([scope, information]) => [
		scope,
		information?.description ?? undefined,
	]),
);

const byName = (a: INodePropertyOptions, b: INodePropertyOptions) =>
	a.name.localeCompare(b.name, 'en');

const optionsOf = (roles: Role[]): INodePropertyOptions[] =>
	roles
		.map(({ slug, displayName, description }) => ({
			name: displayName,
			value: slug,
			description: description ?? undefined,
		}))
		.sort(byName);

const optionsWithType = ({ global, project }: RolesByType): INodePropertyOptions[] => [
	...optionsOf(global).map((option) => ({ ...option, name: `${option.name} (Global)` })),
	...optionsOf(project).map((option) => ({ ...option, name: `${option.name} (Project)` })),
];

const filterRoles = (
	{ global, project }: RolesByType,
	matches: (role: Role) => boolean,
): RolesByType => ({ global: global.filter(matches), project: project.filter(matches) });

const isAssignable = ({ slug, licensed }: Role) =>
	licensed !== false && !UNASSIGNABLE_ROLE_SLUGS.includes(slug);

const isRoleListUnavailable = (error: unknown) =>
	error instanceof NodeApiError && STATUS_CODES_WITHOUT_ROLE_LIST.includes(String(error.httpCode));

async function fetchRoles(context: ILoadOptionsFunctions): Promise<RolesByType> {
	const roles: Partial<RolesByType> = await apiRequest.call(context, 'GET', requestPath`roles`, {});
	return { global: roles.global ?? [], project: roles.project ?? [] };
}

async function fetchAssignableRoles(context: ILoadOptionsFunctions): Promise<RolesByType> {
	try {
		return filterRoles(await fetchRoles(context), isAssignable);
	} catch (error) {
		if (isRoleListUnavailable(error)) {
			return filterRoles(ALL_ROLES, ({ slug }) => ASSIGNABLE_SYSTEM_ROLE_SLUGS.includes(slug));
		}
		throw error;
	}
}

export async function getGlobalRoles(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	return optionsOf((await fetchAssignableRoles(this)).global);
}

/** The API rejects a deletion that reassigns the users to the deleted role. */
export async function getReassignmentRoles(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const roleToDelete = this.getCurrentNodeParameter('roleSlug');
	return (await getGlobalRoles.call(this)).filter(({ value }) => value !== roleToDelete);
}

export async function getProjectRoles(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	return optionsOf((await fetchAssignableRoles(this)).project);
}

export async function getAllRoles(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	try {
		return optionsWithType(await fetchRoles(this));
	} catch (error) {
		if (isRoleListUnavailable(error)) return optionsWithType(ALL_ROLES);
		throw error;
	}
}

export async function getCustomRoles(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const roles = await fetchRoles(this);
	return optionsWithType(filterRoles(roles, ({ systemRole }) => systemRole === false));
}

/**
 * An `instance` rule accepts only global roles, and a `project` rule only project roles. An update
 * has no type, and an expression can hide it, so then the list has the roles of both types.
 */
export async function getRoleMappingRuleRoles(
	this: ILoadOptionsFunctions,
): Promise<INodePropertyOptions[]> {
	const roles = await fetchAssignableRoles(this);
	const ruleType = this.getCurrentNodeParameter('type');
	if (ruleType === 'instance') return optionsOf(roles.global);
	if (ruleType === 'project') return optionsOf(roles.project);
	return optionsWithType(roles);
}

const isRoleType = (value: unknown): value is RoleType => value === 'global' || value === 'project';

// A new role has a type. A role that exists has the type in its slug, for example project:editor.
function currentRoleType(context: ILoadOptionsFunctions): RoleType | undefined {
	const roleType =
		context.getCurrentNodeParameter('roleType') ??
		String(context.getCurrentNodeParameter('roleSlug')).split(':')[0];
	return isRoleType(roleType) ? roleType : undefined;
}

export async function getRoleScopes(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const roleType = currentRoleType(this);
	const { global, project } = CUSTOM_ROLE_SCOPE_WHITELIST;
	const scopes = roleType
		? CUSTOM_ROLE_SCOPE_WHITELIST[roleType]
		: new Set([...global, ...project]);
	return [...scopes]
		.map((scope) => ({ name: scope, value: scope, description: SCOPE_DESCRIPTIONS.get(scope) }))
		.sort(byName);
}
