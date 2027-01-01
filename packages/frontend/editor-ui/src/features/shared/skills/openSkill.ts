import type { SkillViewerOptions } from '@n8n/frontend-module-sdk';
import { useUIStore } from '@/app/stores/ui.store';
import type { AgentSkillModalData } from '@/features/agents/components/AgentSkillModal.vue';
import { AGENT_SKILL_MODAL_KEY } from '@/features/agents/constants';
import { useSkillsStore } from '@/features/settings/context/skills.store';
import {
	PROJECT_SCOPE_PREFIX,
	useSkillScopeDisplay,
} from '@/features/settings/context/skills.utils';

import { useSaveSkillContent } from './useSaveSkillContent';

/** The number of the newest call. A load that ends after a newer call opens nothing. */
let newestRequest = 0;

export type OpenSkillOptions = SkillViewerOptions;

/**
 * Opens a saved skill in the skill editor, for a place that only lists the skill, such as an
 * MCP server. The editor shows the scope, the versions and the source of the skill, as the
 * Skills hub does. A user who can edit the skill saves its content here. The Skills hub keeps
 * the scope, availability and delete actions.
 *
 * Returns false when the skill cannot load, so the caller can show its own fallback. A call that
 * a newer call replaces, or that the caller aborts, opens nothing and returns true, because it
 * needs no fallback.
 */
export async function openSkill(options: OpenSkillOptions): Promise<boolean> {
	const skillsStore = useSkillsStore();
	const { scopeDisplay } = useSkillScopeDisplay();
	const { saveSkillContent } = useSaveSkillContent();

	const request = ++newestRequest;
	const detail = await skillsStore.fetchSkill(options.skillId).catch(() => undefined);
	// Two quick clicks start two loads. The slower one must not open over the newer skill. A
	// caller that the user left must not open the editor on the next view.
	if (request !== newestRequest || options.signal?.aborted) return true;
	if (!detail) return false;

	const scopeValue =
		detail.scope === 'project' && detail.projectId
			? `${PROJECT_SCOPE_PREFIX}${detail.projectId}`
			: detail.scope;
	// A restore keeps the editor open, so the next save must send the hash it produced.
	let skillHash = detail.skillHash;

	const data: AgentSkillModalData = {
		skillId: detail.id,
		skill: detail.skill,
		skillHash: detail.skillHash,
		readOnly: !detail.canEdit,
		...(detail.syncedFrom ? { syncedFrom: detail.syncedFrom } : {}),
		scopeOptions: [{ value: scopeValue, ...scopeDisplay(detail), projectIcon: detail.projectIcon }],
		initialScope: scopeValue,
		projectType: detail.projectType,
		projectIcon: detail.projectIcon,
		latestVersion: detail.latestVersion,
		onRefresh: (latest) => {
			skillHash = latest.skillHash;
		},
		existingSkillNames: [],
		showOpenInHub: true,
		...(options.onAttach
			? {
					skillRefsEnabled: true,
					pickerTarget: 'mcp_server' as const,
					getAttachedSkills: options.getAttachedSkills,
					onAttach: async (skill) => await options.onAttach?.(skill.id),
				}
			: {}),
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
