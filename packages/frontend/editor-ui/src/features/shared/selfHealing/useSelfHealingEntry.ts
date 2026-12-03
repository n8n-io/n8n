import type { ExecutionSelfHealingStatus } from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { INBOX_ASSISTANT_RESULT_VIEW, INBOX_VIEW } from '@n8n/frontend-constants/inbox';
import {
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
	SELF_HEALING_CONFIG_QUERY,
	SELF_HEALING_CONFIGURATION_VIEW,
} from '@n8n/frontend-constants/self-healing';
import { useUsersStore } from '@n8n/stores/users.store';
import {
	TELEMETRY_EVENT,
	type SelfHealingEntryAction,
	type SelfHealingEntrySource,
} from '@n8n/telemetry';
import { computed } from 'vue';
import { useRouter, type RouteLocationRaw } from 'vue-router';

import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { ProjectTypes, type Project } from '@/features/collaboration/projects/projects.types';
import {
	canConfigureSelfHealing,
	isSelfHealingEnabled,
	selfHealingLocation,
} from '@/features/collaboration/projects/projects.utils';

export type SelfHealingProjectInput =
	| string
	| (Pick<Project, 'id' | 'type'> & Partial<Pick<Project, 'scopes' | 'relations'>>);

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

type ResolvedProject = Pick<Project, 'id' | 'type'> &
	Partial<Pick<Project, 'scopes' | 'relations'>>;

function buildPrefillQuery(prefill?: SelfHealingConfigPrefill): Record<string, string> {
	if (!prefill) return {};

	const query: Record<string, string> = {};
	if (prefill.scope === 'all' || prefill.scope === 'selected') {
		query[SELF_HEALING_CONFIG_QUERY.SCOPE] = prefill.scope;
	}

	if (prefill.workflowIds?.length) {
		const uniqueIds = [...new Set(prefill.workflowIds.map((id) => id.trim()).filter(Boolean))];
		if (uniqueIds.length > 0) {
			query[SELF_HEALING_CONFIG_QUERY.WORKFLOW_IDS] = uniqueIds.join(',');
		}
	}

	if (typeof prefill.includeSubWorkflows === 'boolean') {
		query[SELF_HEALING_CONFIG_QUERY.INCLUDE_SUB_WORKFLOWS] = String(prefill.includeSubWorkflows);
	}

	return query;
}

function configurationRouteName(project: Pick<Project, 'type'>): string {
	return selfHealingLocation(project) === 'personalTab'
		? PERSONAL_SELF_HEALING_CONFIGURATION_VIEW
		: SELF_HEALING_CONFIGURATION_VIEW;
}

export function useSelfHealingEntry() {
	const router = useRouter();
	const telemetry = useTelemetry();
	const projectsStore = useProjectsStore();
	const usersStore = useUsersStore();

	const isEnabled = computed(() => isSelfHealingEnabled());

	function resolveProject(
		input: SelfHealingProjectInput | null | undefined,
	): ResolvedProject | undefined {
		if (!input) return undefined;

		const projectId = typeof input === 'string' ? input : input.id;
		if (!projectId) return undefined;

		const current =
			projectsStore.currentProject?.id === projectId ? projectsStore.currentProject : undefined;
		const personal =
			projectsStore.personalProject?.id === projectId ? projectsStore.personalProject : undefined;
		const myProject = projectsStore.myProjects.find((project) => project.id === projectId);

		const type =
			(typeof input !== 'string' ? input.type : undefined) ??
			current?.type ??
			personal?.type ??
			myProject?.type;
		if (!type) return undefined;

		const scopes =
			(typeof input !== 'string' ? input.scopes : undefined) ??
			current?.scopes ??
			myProject?.scopes ??
			personal?.scopes;

		let relations =
			(typeof input !== 'string' ? input.relations : undefined) ??
			current?.relations ??
			personal?.relations;

		// `GET /projects/personal` and `myProjects` omit `relations`, so recognize the user's own
		// personal project before delegating to `canConfigureSelfHealing`.
		if (
			relations === undefined &&
			type === ProjectTypes.Personal &&
			usersStore.currentUserId &&
			(personal !== undefined || myProject?.role === 'project:personalOwner')
		) {
			relations = [{ id: usersStore.currentUserId, role: 'project:personalOwner' }];
		}

		return { id: projectId, type, scopes, relations };
	}

	function canConfigure(project: SelfHealingProjectInput | null | undefined): boolean {
		return canConfigureSelfHealing(resolveProject(project));
	}

	function getNewConfigurationLocation(
		project: SelfHealingProjectInput | null | undefined,
		prefill?: SelfHealingConfigPrefill,
	): RouteLocationRaw | null {
		const resolved = resolveProject(project);
		if (!resolved) return null;

		const query = buildPrefillQuery(prefill);
		return {
			name: configurationRouteName(resolved),
			params: { projectId: resolved.id, configurationId: 'new' },
			...(Object.keys(query).length > 0 ? { query } : {}),
		};
	}

	function getConfigurationLocation(
		project: SelfHealingProjectInput | null | undefined,
		configurationId: number | string,
	): RouteLocationRaw | null {
		const resolved = resolveProject(project);
		if (!resolved) return null;

		return {
			name: configurationRouteName(resolved),
			params: { projectId: resolved.id, configurationId: String(configurationId) },
		};
	}

	function getInboxFixLocation(target?: SelfHealingFixTarget | null): RouteLocationRaw {
		if (!target) {
			return { name: INBOX_VIEW };
		}

		return {
			name: INBOX_ASSISTANT_RESULT_VIEW,
			params: { resultId: target.resultId },
			query: {
				projectId: target.projectId,
				workflowId: target.workflowId,
			},
		};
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

	async function openNewConfiguration(options: {
		project: SelfHealingProjectInput | null | undefined;
		source: SelfHealingEntrySource;
		prefill?: SelfHealingConfigPrefill;
		workflowId?: string;
		executionId?: string;
	}): Promise<boolean> {
		const resolved = resolveProject(options.project);
		if (!canConfigureSelfHealing(resolved) || !resolved) return false;

		const location = getNewConfigurationLocation(resolved, options.prefill);
		if (!location) return false;

		trackEntry({
			source: options.source,
			action: 'create_configuration',
			projectId: resolved.id,
			workflowId: options.workflowId ?? options.prefill?.workflowIds?.[0],
			executionId: options.executionId,
		});
		await router.push(location);
		return true;
	}

	async function openConfiguration(options: {
		project: SelfHealingProjectInput | null | undefined;
		configurationId: number;
		source: SelfHealingEntrySource;
		workflowId?: string;
		executionId?: string;
	}): Promise<boolean> {
		const resolved = resolveProject(options.project);
		if (!canConfigureSelfHealing(resolved) || !resolved) return false;

		const location = getConfigurationLocation(resolved, options.configurationId);
		if (!location) return false;

		trackEntry({
			source: options.source,
			action: 'edit_configuration',
			projectId: resolved.id,
			configurationId: options.configurationId,
			workflowId: options.workflowId,
			executionId: options.executionId,
		});
		await router.push(location);
		return true;
	}

	async function openInboxFix(options: {
		source: SelfHealingEntrySource;
		target?: SelfHealingFixTarget | null;
		projectId?: string;
		workflowId?: string;
		executionId?: string;
	}): Promise<boolean> {
		const location = getInboxFixLocation(options.target);
		trackEntry({
			source: options.source,
			action: 'view_fix',
			projectId: options.target?.projectId ?? options.projectId,
			workflowId: options.target?.workflowId ?? options.workflowId,
			executionId: options.executionId,
			resultId: options.target?.resultId,
		});
		await router.push(location);
		return true;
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
