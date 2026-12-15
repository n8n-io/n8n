import { useUIStore } from '@/app/stores/ui.store';
import type { AgentSkillModalData } from '@/features/agents/components/AgentSkillModal.vue';
import { AGENT_SKILL_MODAL_KEY } from '@/features/agents/constants';
import { useSkillsStore } from '@/features/settings/context/skills.store';
import {
	PROJECT_SCOPE_PREFIX,
	useSkillScopeDisplay,
} from '@/features/settings/context/skills.utils';

import { useSaveSkillContent } from './useSaveSkillContent';

export type OpenSkillOptions = {
	skillId: string;
	/** Adds a remove action to the footer, for example "Remove" from an MCP server. */
	onRemove?: () => void | Promise<void>;
	/** The label of the remove action. */
	removeLabel?: string;
};

/**
 * Opens a saved skill in the skill editor, for a place that only lists the skill, such as an
 * MCP server. The editor shows the scope, the versions and the source of the skill, as the
 * Skills hub does. A user who can edit the skill saves its content here. The Skills hub keeps
 * the scope, availability and delete actions.
 *
 * Returns false when the skill cannot load, so the caller can show its own fallback.
 */
export async function openSkill(options: OpenSkillOptions): Promise<boolean> {
	const skillsStore = useSkillsStore();
	const { scopeDisplay } = useSkillScopeDisplay();
	const { saveSkillContent } = useSaveSkillContent();

	let detail;
	try {
		detail = await skillsStore.fetchSkill(options.skillId);
	} catch {
		return false;
	}

	const scopeValue =
		detail.scope === 'project' && detail.projectId
			? `${PROJECT_SCOPE_PREFIX}${detail.projectId}`
			: detail.scope;
	// A restore keeps the editor open, so the next save must send the hash it produced.
	let skillHash = detail.skillHash;

	const data: AgentSkillModalData = {
		skillId: detail.id,
		skill: detail.skill,
		readOnly: !detail.canEdit,
		...(detail.syncedFrom ? { syncedFrom: detail.syncedFrom } : {}),
		scopeOptions: [{ value: scopeValue, ...scopeDisplay(detail), projectIcon: detail.projectIcon }],
		initialScope: scopeValue,
		projectType: detail.projectType,
		projectIcon: detail.projectIcon,
		latestVersion: detail.latestVersion,
		existingSkillNames: [],
		showOpenInHub: true,
		...(options.onRemove
			? {
					onRemove: async () => await options.onRemove?.(),
					...(options.removeLabel ? { removeLabel: options.removeLabel } : {}),
				}
			: {}),
		onConfirm: async ({ skill }) => {
			const result = await saveSkillContent({ id: detail.id, skillHash }, skill);
			if (!result.saved) return result;
			skillHash = result.response.skillHash;
			return undefined;
		},
	};

	useUIStore().openModalWithData({ name: AGENT_SKILL_MODAL_KEY, data });
	return true;
}
