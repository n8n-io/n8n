import type { SkillScope } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import type { SkillPickerOptions } from '@n8n/frontend-module-sdk';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed } from 'vue';

import { useUIStore } from '@/app/stores/ui.store';
import type {
	AgentSkillConfirmResult,
	AgentSkillModalData,
} from '@/features/agents/components/AgentSkillModal.vue';
import { getNewSkillName } from '@/features/agents/composables/useAgentApi';
import { useAgentProjectBreadcrumb } from '@/features/agents/composables/useAgentProjectBreadcrumb';
import { AGENT_SKILL_MODAL_KEY } from '@/features/agents/constants';
import {
	isSkillNameTakenError,
	normalizeAgentSkillForSave,
} from '@/features/agents/utils/agentSkill';
import { createSkill, saveSkill } from '@/features/settings/context/skills.api';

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
		// The project name as the agent builder shows it. The modal names its tab and option with it.
		projectLabel:
			useAgentProjectBreadcrumb(computed(() => options.projectId)).projectName.value ?? undefined,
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
		...(options.onRemove
			? { onRemove: async (skillId: string) => await options.onRemove?.(skillId) }
			: {}),
		// The modal stays open when the save fails, so the user keeps what they typed.
		onConfirm: async ({
			skill,
			availableTo,
			method,
			telemetry,
			id: existingSkillId,
			baseSkillHash,
		}) => {
			const normalizedSkill = normalizeAgentSkillForSave(skill);
			if (existingSkillId) {
				if (!baseSkillHash) return { saved: false };
				try {
					await saveSkill(rootStore.restApiContext, existingSkillId, {
						...normalizedSkill,
						references: normalizedSkill.references ?? [],
						baseSkillHash,
					});
					return { saved: true, skillId: existingSkillId };
				} catch (error) {
					return confirmFailed(error, 'settings.context.skills.error.save');
				}
			}
			let skillId: string;
			try {
				const created = await createSkill(rootStore.restApiContext, {
					...scopeOf(availableTo),
					skill: normalizedSkill,
					...(method ? { method } : {}),
					...(telemetry ? { telemetry } : {}),
				});
				skillId = created.id;
			} catch (error) {
				return confirmFailed(error);
			}
			// The skill exists now. A failed add shows its own error, and the user can add the
			// skill from the picker later.
			await options.onAttach(skillId);
			return { saved: true, skillId };
		},
	};

	function confirmFailed(
		error: unknown,
		messageKey: BaseTextKey = 'agents.builder.skills.create.error',
	): AgentSkillConfirmResult {
		if (isSkillNameTakenError(error)) {
			return {
				saved: false,
				nameError: i18n.baseText('settings.context.skills.error.nameTaken'),
			};
		}
		toast.showError(error, i18n.baseText(messageKey));
		return { saved: false };
	}

	useUIStore().openModalWithData({ name: AGENT_SKILL_MODAL_KEY, data });
}
