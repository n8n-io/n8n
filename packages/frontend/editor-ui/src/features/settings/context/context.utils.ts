import type {
	AiPreferenceScope,
	AiPreferenceSortOption,
	AiPreferenceUserDto,
} from '@n8n/api-types';
import { AI_PREFERENCES_SORT_OPTIONS, aiPreferenceScopeOf } from '@n8n/api-types';
import type { TableOptions } from '@n8n/design-system/legacy';
import { getResourcePermissions } from '@n8n/permissions';
import { ResponseError } from '@n8n/rest-api-client';

import { hasPermission } from '@/app/utils/rbac/permissions';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { splitName } from '@/features/collaboration/projects/projects.utils';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';

import { CONTEXT_DEFAULT_SORT_BY } from './context.constants';
import type { Preference, PreferencePermissions } from './context.types';

export function preferenceScope(row: Pick<Preference, 'userId' | 'projectId'>): AiPreferenceScope {
	return aiPreferenceScopeOf(row);
}

/** How the badge and the picker name a row. */
export type PreferenceAudience =
	| { kind: 'instance' }
	| { kind: 'user'; own: boolean; user: AiPreferenceUserDto | null }
	| { kind: 'personalProject'; own: boolean; ownerName: string }
	| { kind: 'project'; name: string | null };

export function preferenceAudience(
	row: Preference,
	currentUserId: string | undefined,
): PreferenceAudience {
	switch (preferenceScope(row)) {
		case 'instance':
			return { kind: 'instance' };
		case 'user':
			return { kind: 'user', own: row.userId === currentUserId, user: row.user };
		case 'project':
			if (row.project?.type === 'personal') {
				// A personal project is named `First Last <email>`; the owner is the name part.
				const { name, email } = splitName(row.project.name);
				return {
					kind: 'personalProject',
					own: row.projectId === useProjectsStore().personalProject?.id,
					ownerName: name ?? email ?? row.project.name,
				};
			}
			return { kind: 'project', name: row.project?.name ?? null };
	}
}

export function preferenceUserName(user: AiPreferenceUserDto | null): string {
	if (!user) return '';
	const fullName = [user.firstName, user.lastName].filter(Boolean).join(' ');
	return fullName || user.email || '';
}

/** The table sort as a list endpoint takes it. A column the endpoint cannot sort is dropped. */
export function toSortOption<T extends string>(
	sortBy: TableOptions['sortBy'],
	options: readonly T[],
): T | undefined {
	const [sort] = sortBy.length > 0 ? sortBy : CONTEXT_DEFAULT_SORT_BY;
	const option = `${sort.id}:${sort.desc ? 'desc' : 'asc'}`;
	return options.find((candidate) => candidate === option);
}

export function toPreferenceSortOption(
	sortBy: TableOptions['sortBy'],
): AiPreferenceSortOption | undefined {
	return toSortOption(sortBy, AI_PREFERENCES_SORT_OPTIONS);
}

/** A third click on a sorted column turns its order around instead of clearing the sort. */
export function keepSortOnClear(
	previous: TableOptions['sortBy'],
	next: TableOptions['sortBy'],
): TableOptions['sortBy'] {
	const [last] = previous;
	return next.length > 0 || !last ? next : [{ id: last.id, desc: !last.desc }];
}

/** The API reports row scopes in the `aiPreference` namespace whatever granted them. */
export function toPreferencePermissions(row: Preference): PreferencePermissions {
	const permissions = getResourcePermissions(row.scopes).aiPreference;
	return {
		update: permissions?.update === true,
		delete: permissions?.delete === true,
	};
}

/* Write checks for the scope picker, before a row exists. */

export function canWriteProjectScope(projectId: string | null | undefined): boolean {
	if (!projectId) return false;
	const project = useProjectsStore().myProjects.find((candidate) => candidate.id === projectId);
	return getResourcePermissions(project?.scopes).projectAiPreference?.create === true;
}

export function canWriteInstanceScope(): boolean {
	const { currentUser } = useUsersStore();
	return getResourcePermissions(currentUser?.globalScopes).aiPreference?.create === true;
}

/* The same two checks for skills, which have their own scopes. */

function skillScopeProjects() {
	const { myProjects, personalProject } = useProjectsStore();
	return personalProject && !myProjects.some(({ id }) => id === personalProject.id)
		? [...myProjects, personalProject]
		: myProjects;
}

export function canWriteProjectSkillScope(projectId: string | null | undefined): boolean {
	if (!projectId) return false;
	const project = skillScopeProjects().find((candidate) => candidate.id === projectId);
	return getResourcePermissions(project?.scopes).projectSkill?.create === true;
}

export function canWriteInstanceSkillScope(): boolean {
	const { currentUser } = useUsersStore();
	return getResourcePermissions(currentUser?.globalScopes).skill?.create === true;
}

export function canReadSkillScope(projectId: string | null): boolean {
	return (
		projectId === null ||
		useUsersStore().currentUser?.globalScopes?.includes('projectSkill:read') === true ||
		skillScopeProjects().some(
			(project) => project.id === projectId && project.scopes?.includes('projectSkill:read'),
		)
	);
}

/** Destinations where the user can both read and add skills. Global uses a null project ID. */
export function getSkillCatalogTargets(): Array<string | null> {
	const { personalProject } = useProjectsStore();
	const targets: Array<string | null> = [];
	const global = useUsersStore().currentUser?.globalScopes;
	if (global?.includes('skill:read') && global.includes('skill:create')) targets.push(null);
	for (const project of skillScopeProjects()) {
		if (project.type !== 'team' && project.id !== personalProject?.id) continue;
		if (
			project.scopes?.includes('projectSkill:read') &&
			project.scopes.includes('projectSkill:create')
		) {
			targets.push(project.id);
		}
	}
	return targets;
}

/**
 * Skills are on while agents, n8n Assistant or instance MCP access is on, and the
 * agents module is active. The backend `SkillsGate` uses the same rule. The skills
 * routes answer 404 while skills are off.
 */
export function isContextSkillsEnabled(): boolean {
	const settingsStore = useSettingsStore();
	const { moduleSettings } = settingsStore;
	return (
		settingsStore.isModuleActive('agents') === true &&
		(moduleSettings.agents?.enabled === true ||
			moduleSettings['instance-ai']?.enabled === true ||
			moduleSettings.mcp?.mcpAccessEnabled === true)
	);
}

export function isContextPreferencesEnabled(): boolean {
	const { settings, moduleSettings } = useSettingsStore();
	return (
		settings.aiPreferences?.enabled === true &&
		(moduleSettings['instance-ai']?.enabled === true ||
			moduleSettings.mcp?.mcpAccessEnabled === true)
	);
}

export function canManageContextPreferences(): boolean {
	return hasPermission(['rbac'], { rbac: { scope: 'aiPreference:manage' } });
}

/** The service builds the cap message from the scope and the number, so match the fixed part. */
const SCOPE_FULL_MESSAGE = 'cannot hold more than';

/**
 * Why a save from the settings page did not land, in the same words the assistant surfaces use.
 * The service marks stale writes in metadata. Other 409s are duplicates; 403 is a scope the user
 * may not write. A 400 covers the per-scope cap and several malformed requests alike, so only
 * the cap message counts as `scope_full`. Anything else is `failed`, which keeps a form bug out
 * of the number that reviews the cap.
 */
export function preferenceWriteRejectionReason(
	error: unknown,
): 'duplicate' | 'scope_full' | 'not_permitted' | 'failed' {
	if (!(error instanceof ResponseError)) return 'failed';
	if (error.httpStatusCode === 409) {
		return error.meta?.reason === 'stale' ? 'failed' : 'duplicate';
	}
	if (error.httpStatusCode === 403) return 'not_permitted';
	if (error.httpStatusCode === 400 && error.message.includes(SCOPE_FULL_MESSAGE)) {
		return 'scope_full';
	}
	return 'failed';
}
