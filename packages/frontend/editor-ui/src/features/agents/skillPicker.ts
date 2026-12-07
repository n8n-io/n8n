import type { SkillScope } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import type { SkillPickerOptions } from '@n8n/frontend-module-sdk';
import { useI18n } from '@n8n/i18n';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useRootStore } from '@n8n/stores/useRootStore';

import { useUIStore } from '@/app/stores/ui.store';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type {
	AgentSkillConfirmResult,
	AgentSkillModalData,
} from '@/features/agents/components/AgentSkillModal.vue';
import { getNewSkillName } from '@/features/agents/composables/useAgentApi';
import { AGENT_SKILL_MODAL_KEY } from '@/features/agents/constants';
import {
	isSkillNameTakenError,
	normalizeAgentSkillForSave,
} from '@/features/agents/utils/agentSkill';
import { createSkill } from '@/features/settings/context/skills.api';

/**
 * Opens the "Add skill" modal of the agent builder for a target that is not an agent. A skill
 * that the user creates in the modal goes to the target in the same flow.
 */
export function openSkillPicker(options: SkillPickerOptions) {
	const i18n = useI18n();
	const toast = useToast();
	const rootStore = useRootStore();

	// "Available to" in the modal: the project of the target, or the whole instance.
	const scopeOf = (availableTo?: string): { scope: SkillScope; projectId?: string } =>
		availableTo === 'instance'
			? { scope: 'instance' }
			: { scope: 'project', projectId: options.projectId };

	const data: AgentSkillModalData = {
		projectId: options.projectId,
		projectLabel: projectLabel(options.projectId),
		pickerTarget: options.target,
		skillRefsEnabled: true,
		canCreateInstanceSkills: useRBACStore().hasScope('skill:create'),
		listSkills: options.listSkills,
		getAttachedSkills: options.getAttachedSkills,
		// The skills module refuses a name that the scope already has, so the server gives the default.
		getDefaultName: async (availableTo) =>
			await getNewSkillName(rootStore.restApiContext, {
				...scopeOf(availableTo),
				name: i18n.baseText('agents.builder.skills.defaultName'),
			}),
		onAttach: async (skill) => await options.onAttach(skill.id),
		// The modal stays open when the create fails, so the user keeps what they typed.
		onConfirm: async ({ skill, availableTo, method, telemetry }) => {
			let skillId: string;
			try {
				const created = await createSkill(rootStore.restApiContext, {
					...scopeOf(availableTo),
					skill: normalizeAgentSkillForSave(skill),
					...(method ? { method } : {}),
					...(telemetry ? { telemetry } : {}),
				});
				skillId = created.id;
			} catch (error) {
				return createFailed(error);
			}
			// The skill exists now. A failed add shows its own error, and the user can add the
			// skill from the picker later.
			await options.onAttach(skillId);
			return { saved: true, skillId };
		},
	};

	function createFailed(error: unknown): AgentSkillConfirmResult {
		if (isSkillNameTakenError(error)) {
			return {
				saved: false,
				nameError: i18n.baseText('settings.context.skills.error.nameTaken'),
			};
		}
		toast.showError(error, i18n.baseText('agents.builder.skills.create.error'));
		return { saved: false };
	}

	useUIStore().openModalWithData({ name: AGENT_SKILL_MODAL_KEY, data });
}

/** The project name as the agent builder shows it. The modal names its tab and option with it. */
function projectLabel(projectId: string): string | undefined {
	const projectsStore = useProjectsStore();
	const project = [
		projectsStore.personalProject,
		projectsStore.currentProject,
		...projectsStore.myProjects,
	].find((candidate) => candidate?.id === projectId);
	if (!project) return undefined;
	return project.type === 'personal'
		? useI18n().baseText('projects.menu.personal')
		: (project.name ?? undefined);
}
