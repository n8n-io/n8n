import type { SkillDetail, SkillSaveResponse } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';

import type { AgentSkillConfirmFailure } from '@/features/agents/components/AgentSkillModal.vue';
import type { AgentSkill } from '@/features/agents/types';
import { isSkillNameTakenError } from '@/features/agents/utils/agentSkill';
import { useSkillsStore } from '@/features/settings/context/skills.store';

export type SaveSkillContentResult =
	| { saved: true; response: SkillSaveResponse }
	| AgentSkillConfirmFailure;

/**
 * Saves new content for a skill that the user opened outside the Skills hub. The save sends
 * the hash of the content the user started from, so it cannot overwrite a newer version.
 */
export function useSaveSkillContent() {
	const i18n = useI18n();
	const skillsStore = useSkillsStore();
	const { showError } = useToast();

	async function saveSkillContent(
		current: Pick<SkillDetail, 'id' | 'skillHash'>,
		skill: AgentSkill,
	): Promise<SaveSkillContentResult> {
		try {
			const response = await skillsStore.saveSkill(current.id, {
				name: skill.name,
				description: skill.description,
				instructions: skill.instructions,
				// An empty list clears the references, where an absent one would keep them.
				references: skill.references ?? [],
				baseSkillHash: current.skillHash,
			});
			return { saved: true, response };
		} catch (error) {
			if (isSkillNameTakenError(error)) {
				return {
					saved: false,
					nameError: i18n.baseText('settings.context.skills.error.nameTaken'),
				};
			}
			showError(error, i18n.baseText('settings.context.skills.error.save'));
			return { saved: false };
		}
	}

	return { saveSkillContent };
}
