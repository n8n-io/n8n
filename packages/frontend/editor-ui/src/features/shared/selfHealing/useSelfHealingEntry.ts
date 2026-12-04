import type { ExecutionSelfHealingStatus } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { INBOX_VIEW } from '@n8n/frontend-constants/inbox';
import {
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
	SELF_HEALING_CONFIG_QUERY,
	SELF_HEALING_CONFIGURATION_VIEW,
} from '@n8n/frontend-constants/self-healing';
import { selfHealingResultLocation } from '@n8n/frontend-module-inbox';
import { useUsersStore } from '@n8n/stores/users.store';
import {
	TELEMETRY_EVENT,
	type SelfHealingEntryAction,
	type SelfHealingEntrySource,
} from '@n8n/telemetry';
import { computed } from 'vue';
import {
	isNavigationFailure,
	useRouter,
	type LocationQueryRaw,
	type RouteLocationRaw,
} from 'vue-router';

import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { ProjectTypes, type Project } from '@/features/collaboration/projects/projects.types';
import {
	canConfigureSelfHealing,
	isSelfHealingEnabled,
	selfHealingLocation,
} from '@/features/collaboration/projects/projects.utils';

type ResolvedProject = Pick<Project, 'id' | 'type'> &
	Partial<Pick<Project, 'scopes' | 'relations'>>;

export type SelfHealingProjectInput = string | ResolvedProject;

export type SelfHealingConfigPrefill = {
	scope?: 'all' | 'selected';
	workflowIds?: string[];
	includeSubWorkflows?: boolean;
};

export type SelfHealingFixTarget = Pick<
	ExecutionSelfHealingStatus,
	'resultId' | 'projectId' | 'workflowId'
>;

export type SelfHealingEntryTelemetryInput = {
	source: SelfHealingEntrySource;
	action: SelfHealingEntryAction;
	projectId?: string;
	workflowId?: string;
	executionId?: string;
	configurationId?: number;
	resultId?: string;
};

/** Each workflow ID is a separate query value, so an ID that contains a comma stays whole. */
function buildPrefillQuery(prefill: SelfHealingConfigPrefill = {}): LocationQueryRaw {
	const query: LocationQueryRaw = {};
	if (prefill.scope) query[SELF_HEALING_CONFIG_QUERY.SCOPE] = prefill.scope;
	if (prefill.workflowIds?.length) {
		query[SELF_HEALING_CONFIG_QUERY.WORKFLOW_IDS] = [...new Set(prefill.workflowIds)];
	}
	if (prefill.includeSubWorkflows !== undefined) {
		query[SELF_HEALING_CONFIG_QUERY.INCLUDE_SUB_WORKFLOWS] = String(prefill.includeSubWorkflows);
	}
	return query;
}

function configurationLocation(
	project: ResolvedProject,
	configurationId: string,
	query: LocationQueryRaw = {},
): RouteLocationRaw {
	return {
		name:
			selfHealingLocation(project) === 'personalTab'
				? PERSONAL_SELF_HEALING_CONFIGURATION_VIEW
				: SELF_HEALING_CONFIGURATION_VIEW,
		params: { projectId: project.id, configurationId },
		...(Object.keys(query).length > 0 ? { query } : {}),
	};
}

export function useSelfHealingEntry() {
	const router = useRouter();
	const telemetry = useTelemetry();
	const projectsStore = useProjectsStore();
	const usersStore = useUsersStore();

	const isEnabled = computed(() => isSelfHealingEnabled());

	// `GET /projects/personal` and `myProjects` omit `relations`, so recognize the user's own
	// personal project before delegating to `canConfigureSelfHealing`.
	function ownPersonalRelations(
		type: Project['type'],
		isOwnProject: boolean,
	): Project['relations'] | undefined {
		const userId = usersStore.currentUserId;
		if (type !== ProjectTypes.Personal || !isOwnProject || !userId) return undefined;
		return [{ id: userId, role: 'project:personalOwner' }];
	}

	function resolveProject(
		input: SelfHealingProjectInput | null | undefined,
	): ResolvedProject | undefined {
		if (!input) return undefined;
		const given: Pick<Project, 'id'> & Partial<ResolvedProject> =
			typeof input === 'string' ? { id: input } : input;
		if (!given.id) return undefined;

		const current =
			projectsStore.currentProject?.id === given.id ? projectsStore.currentProject : undefined;
		const personal =
			projectsStore.personalProject?.id === given.id ? projectsStore.personalProject : undefined;
		const myProject = projectsStore.myProjects.find(({ id }) => id === given.id);

		const type = given.type ?? current?.type ?? personal?.type ?? myProject?.type;
		if (!type) return undefined;

		const isOwnProject = personal !== undefined || myProject?.role === 'project:personalOwner';
		return {
			id: given.id,
			type,
			scopes: given.scopes ?? current?.scopes ?? myProject?.scopes ?? personal?.scopes,
			relations:
				given.relations ??
				current?.relations ??
				personal?.relations ??
				ownPersonalRelations(type, isOwnProject),
		};
	}

	function canConfigure(project: SelfHealingProjectInput | null | undefined): boolean {
		return canConfigureSelfHealing(resolveProject(project));
	}

	function getNewConfigurationLocation(
		project: SelfHealingProjectInput | null | undefined,
		prefill?: SelfHealingConfigPrefill,
	): RouteLocationRaw | null {
		const resolved = resolveProject(project);
		return resolved ? configurationLocation(resolved, 'new', buildPrefillQuery(prefill)) : null;
	}

	function getConfigurationLocation(
		project: SelfHealingProjectInput | null | undefined,
		configurationId: number | string,
	): RouteLocationRaw | null {
		const resolved = resolveProject(project);
		return resolved ? configurationLocation(resolved, String(configurationId)) : null;
	}

	function getInboxFixLocation(target?: SelfHealingFixTarget | null): RouteLocationRaw {
		return target ? selfHealingResultLocation(target) : { name: INBOX_VIEW };
	}

	function trackEntry(input: SelfHealingEntryTelemetryInput): void {
		telemetry.track(TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT, {
			source: input.source,
			action: input.action,
			...(input.projectId ? { project_id: input.projectId } : {}),
			...(input.workflowId ? { workflow_id: input.workflowId } : {}),
			...(input.executionId ? { execution_id: input.executionId } : {}),
			...(input.configurationId !== undefined ? { configuration_id: input.configurationId } : {}),
			...(input.resultId ? { result_id: input.resultId } : {}),
		});
	}

	/** Returns false when a guard stops the navigation. */
	async function navigate(location: RouteLocationRaw): Promise<boolean> {
		return !isNavigationFailure(await router.push(location));
	}

	async function openNewConfiguration(options: {
		project: SelfHealingProjectInput | null | undefined;
		source: SelfHealingEntrySource;
		prefill?: SelfHealingConfigPrefill;
		workflowId?: string;
		executionId?: string;
	}): Promise<boolean> {
		const resolved = resolveProject(options.project);
		if (!resolved || !canConfigureSelfHealing(resolved)) return false;

		trackEntry({
			source: options.source,
			action: 'create_configuration',
			projectId: resolved.id,
			workflowId: options.workflowId ?? options.prefill?.workflowIds?.[0],
			executionId: options.executionId,
		});
		return await navigate(
			configurationLocation(resolved, 'new', buildPrefillQuery(options.prefill)),
		);
	}

	async function openConfiguration(options: {
		project: SelfHealingProjectInput | null | undefined;
		configurationId: number;
		source: SelfHealingEntrySource;
		workflowId?: string;
		executionId?: string;
	}): Promise<boolean> {
		const resolved = resolveProject(options.project);
		if (!resolved || !canConfigureSelfHealing(resolved)) return false;

		trackEntry({
			source: options.source,
			action: 'edit_configuration',
			projectId: resolved.id,
			configurationId: options.configurationId,
			workflowId: options.workflowId,
			executionId: options.executionId,
		});
		return await navigate(configurationLocation(resolved, String(options.configurationId)));
	}

	async function openInboxFix(options: {
		source: SelfHealingEntrySource;
		target?: SelfHealingFixTarget | null;
		projectId?: string;
		workflowId?: string;
		executionId?: string;
	}): Promise<boolean> {
		trackEntry({
			source: options.source,
			action: 'view_fix',
			projectId: options.target?.projectId ?? options.projectId,
			workflowId: options.target?.workflowId ?? options.workflowId,
			executionId: options.executionId,
			resultId: options.target?.resultId,
		});
		return await navigate(getInboxFixLocation(options.target));
	}

	return {
		isEnabled,
		canConfigure,
		getNewConfigurationLocation,
		getConfigurationLocation,
		getInboxFixLocation,
		trackEntry,
		openNewConfiguration,
		openConfiguration,
		openInboxFix,
	};
}
