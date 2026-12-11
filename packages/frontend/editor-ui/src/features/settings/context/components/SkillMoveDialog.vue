<script setup lang="ts">
import type { SkillUsedBy } from '@n8n/api-types';
import { computed, ref, watch } from 'vue';
import { useI18n } from '@n8n/i18n';
import { I18nT } from 'vue-i18n';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nText,
} from '@n8n/design-system';

import type { AgentSkillModalScopeOption } from '@/features/agents/components/AgentSkillModal.vue';
import { moveBlockedMessage } from '@/features/agents/utils/agentSkill';
import ProjectSharing from '@/features/collaboration/projects/components/ProjectSharing.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type {
	ProjectListItem,
	ProjectSharingData,
} from '@/features/collaboration/projects/projects.types';
import type { ProjectSearchFn } from '@/features/collaboration/projects/projects.utils';

const props = defineProps<{
	open: boolean;
	/** The saved skill's name, for the message line. */
	name: string;
	/** The label of the scope the skill is in now. */
	currentScope: string;
	/** Where the user may move the skill. The current scope is not listed. */
	scopeOptions: AgentSkillModalScopeOption[];
	/** The agents that use the skill. A move that drops them stays blocked. */
	usedBy?: SkillUsedBy;
	/** Why a destination is blocked, by scope value. */
	blockedReasons?: Map<string, string>;
	/** True while the caller saves the move. */
	moving?: boolean;
	/** True when the dialog opens over another dialog, so its overlay dims that dialog. */
	stacked?: boolean;
	/** The agent that asks for the move. It keeps the skill, so it does not block the move. */
	keepAgentId?: string;
}>();
const emit = defineEmits<{
	'update:open': [open: boolean];
	/** Asks for the move. The caller saves the skill in the destination scope. */
	confirm: [scope: string];
}>();

const i18n = useI18n();
const projectsStore = useProjectsStore();
const selected = ref<ProjectSharingData | null>(null);
const destination = computed(() => selected.value?.id ?? '');

/**
 * The picker lists projects, as the workflow move modal does. Each scope becomes a list
 * item with the scope value as its id. A project scope shows the project's own icon.
 * The user's own personal project is named as such, not by the user's name and email.
 */
const destinationItems = computed<ProjectListItem[]>(() =>
	props.scopeOptions.map((option) => {
		const projectId = option.target?.projectId;
		const isOwnPersonal = !!projectId && projectId === projectsStore.personalProject?.id;
		const project = isOwnPersonal
			? projectsStore.personalProject
			: projectsStore.myProjects.find(({ id }) => id === projectId);
		const now = `${Date.now()}`;
		return {
			id: option.value,
			name: isOwnPersonal
				? i18n.baseText('settings.context.skills.moveSkill.personalProject')
				: (project?.name ?? option.label),
			type: project?.type ?? (projectId ? 'team' : 'public'),
			icon: project?.icon ?? { type: 'icon', value: option.icon },
			role: 'member',
			createdAt: project?.createdAt ?? now,
			updatedAt: project?.updatedAt ?? now,
		};
	}),
);

const searchDestinations: ProjectSearchFn = async (query) => {
	const lowerQuery = query.toLowerCase();
	const data = destinationItems.value.filter(
		(item) => !query || (item.name?.toLowerCase().includes(lowerQuery) ?? false),
	);
	return { count: data.length, data };
};

const picked = computed(() =>
	props.scopeOptions.find((option) => option.value === destination.value),
);

/** Why the move would take the skill from agents that use it. The move stays blocked. */
const moveWarning = computed(() => {
	const option = picked.value;
	const usage = props.usedBy;
	if (!option?.target || !usage) return '';
	return moveBlockedMessage(i18n, usage, option.target, option.label, props.keepAgentId);
});

/** Why the picked destination cannot take the skill, or an empty string. */
const blockedReason = computed(() =>
	destination.value ? (props.blockedReasons?.get(destination.value) ?? '') : '',
);

const canMove = computed(
	() => !!destination.value && !moveWarning.value && !blockedReason.value && !props.moving,
);

watch(
	() => props.open,
	(open) => {
		// Each move starts at the scope list, so a re-open shows no stale choice.
		if (open) selected.value = null;
	},
);

function move() {
	if (!canMove.value) return;
	emit('confirm', destination.value);
}
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		:stacked="stacked"
		:header="i18n.baseText('settings.context.skills.moveSkill.title')"
		data-test-id="skill-move-dialog"
		@update:open="(next: boolean) => emit('update:open', next)"
	>
		<N8nDialogBody>
			<N8nDialogDescription>
				<I18nT keypath="settings.context.skills.moveSkill.message" scope="global">
					<template #name>
						<strong>{{ name }}</strong>
					</template>
					<template #scope>{{ currentScope }}</template>
				</I18nT>
			</N8nDialogDescription>
			<div :class="$style.block">
				<N8nText color="text-dark">
					{{ i18n.baseText('settings.context.skills.moveSkill.destination.label') }}
				</N8nText>
				<ProjectSharing
					v-model="selected"
					class="pt-2xs"
					:search-fn="searchDestinations"
					:placeholder="i18n.baseText('settings.context.skills.moveSkill.placeholder')"
					data-test-id="skill-move-scope"
				/>
			</div>
			<N8nText v-if="scopeOptions.length === 0">{{
				i18n.baseText('settings.context.skills.moveSkill.noDestinations')
			}}</N8nText>
			<div v-if="moveWarning || blockedReason" :class="$style.callouts">
				<N8nCallout v-if="moveWarning" theme="danger" data-test-id="skill-move-warning">
					{{ moveWarning }}
				</N8nCallout>
				<N8nCallout v-if="blockedReason" theme="warning" data-test-id="skill-move-blocked">
					{{ blockedReason }}
				</N8nCallout>
			</div>
		</N8nDialogBody>
		<N8nDialogFooter>
			<div :class="$style.footer">
				<N8nButton
					variant="outline"
					:label="i18n.baseText('generic.cancel')"
					:disabled="moving"
					data-test-id="skill-move-cancel"
					@click="emit('update:open', false)"
				/>
				<N8nButton
					:disabled="!canMove"
					:loading="moving"
					:label="i18n.baseText('settings.context.skills.moveSkill.confirm')"
					data-test-id="skill-move-submit"
					@click="move"
				/>
			</div>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style module lang="scss">
.block {
	margin-bottom: var(--spacing--sm);
}

.footer {
	display: flex;
	gap: var(--spacing--2xs);
	justify-content: flex-end;
}

/* The block above supplies the gap before the first callout. */
.callouts {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
