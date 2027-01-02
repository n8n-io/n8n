<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue';
import { useI18n } from '@n8n/i18n';
import {
	N8nAvatar,
	N8nBadge,
	N8nButton,
	N8nItem,
	N8nItemGroup,
	N8nText,
	N8nTooltip,
	isIconOrEmoji,
	type IconOrEmoji,
} from '@n8n/design-system';
import ProjectIcon from '@/features/collaboration/projects/components/ProjectIcon.vue';
import {
	ProjectTypes,
	type ProjectSharingData,
} from '@/features/collaboration/projects/projects.types';
import { splitName } from '@/features/collaboration/projects/projects.utils';

export type WorkflowSharingEntry = {
	project: ProjectSharingData;
	/** `added` and `removed` take effect when the user saves. */
	status: 'shared' | 'added' | 'removed';
};

const props = defineProps<{
	homeProject: ProjectSharingData;
	entries: WorkflowSharingEntry[];
	/** Personal project of the viewer, to mark their own row. */
	viewerProjectId?: string;
	readonly?: boolean;
	/** Blocks changes while a save runs. */
	disabled?: boolean;
}>();

const emit = defineEmits<{
	remove: [project: ProjectSharingData];
	restore: [project: ProjectSharingData];
}>();

const i18n = useI18n();
const root = useTemplateRef<HTMLElement>('root');

const DEFAULT_PROJECT_ICON: IconOrEmoji = { type: 'icon', value: 'layers' };

function describe(project: ProjectSharingData) {
	const { name, email } = splitName(project.name ?? '');
	const nameParts = (name ?? email ?? '').split(' ');
	const lastName = nameParts.length > 1 ? nameParts.pop() : '';
	return {
		title: name ?? email ?? '',
		email: name ? email : undefined,
		firstName: nameParts.join(' '),
		lastName,
		isViewer: project.id === props.viewerProjectId,
	};
}

const owner = computed(() => ({
	...describe(props.homeProject),
	icon:
		props.homeProject.type === ProjectTypes.Team
			? isIconOrEmoji(props.homeProject.icon)
				? props.homeProject.icon
				: DEFAULT_PROJECT_ICON
			: undefined,
}));

const rows = computed(() =>
	props.entries.map(({ project, status }) => {
		const person = describe(project);
		const accessText = {
			shared: i18n.baseText('workflows.shareModal.role.canEdit'),
			added: i18n.baseText('workflows.shareModal.list.willGetAccess'),
			removed: i18n.baseText('workflows.shareModal.list.willLoseAccess'),
		}[status];
		// The email tells apart people who have the same name.
		const accessibleName = person.email ? `${person.title} (${person.email})` : person.title;
		return { ...person, project, isRemoved: status === 'removed', accessText, accessibleName };
	}),
);

/**
 * Remove and Undo replace each other, so keep keyboard focus on the same row. An unsaved person
 * leaves the list: focus the next row, or the dialog. The user select would open its dropdown.
 */
async function focusRow(projectId: string, index: number) {
	await nextTick();
	const elements = [...(root.value?.querySelectorAll<HTMLElement>('[data-project-id]') ?? [])];
	const row =
		elements.find((element) => element.dataset.projectId === projectId) ??
		elements[Math.min(index, elements.length - 1)];
	const target =
		row?.querySelector('button') ?? root.value?.closest<HTMLElement>('[role="dialog"]');
	target?.focus();
}

function rowIndex(projectId: string) {
	return rows.value.findIndex(({ project }) => project.id === projectId);
}

function remove(project: ProjectSharingData) {
	const index = rowIndex(project.id);
	emit('remove', project);
	void focusRow(project.id, index);
}

function restore(project: ProjectSharingData) {
	const index = rowIndex(project.id);
	emit('restore', project);
	void focusRow(project.id, index);
}
</script>

<template>
	<div ref="root" :class="$style.list">
		<N8nItemGroup as="ul">
			<N8nItem orientation="auto" stack-below="compact" data-test-id="workflow-sharing-owner">
				<template #media>
					<ProjectIcon v-if="owner.icon" :icon="owner.icon" size="large" :round="true" />
					<N8nAvatar v-else :first-name="owner.firstName" :last-name="owner.lastName" />
				</template>
				<template #content>
					<div :class="$style.name">
						<N8nText tag="bdi" bold step="sm" color="text-dark">{{ owner.title }}</N8nText>
						<N8nText v-if="owner.isViewer" step="sm" color="text-light" :class="$style.viewer">
							{{ i18n.baseText('workflows.shareModal.list.you') }}
						</N8nText>
					</div>
					<N8nText v-if="owner.email" step="sm" color="text-light" :class="$style.name">
						<bdi>{{ owner.email }}</bdi>
					</N8nText>
				</template>
				<template #actions>
					<div :class="[$style.trailing, { [$style.withRemove]: !props.readonly }]">
						<N8nBadge variant="outline">{{ i18n.baseText('auth.roles.owner') }}</N8nBadge>
					</div>
				</template>
			</N8nItem>
		</N8nItemGroup>

		<section v-if="rows.length" :class="$style.users">
			<N8nText tag="h3" step="2xs" color="text-light" bold :class="$style.heading">
				{{ i18n.baseText('workflows.shareModal.list.users') }}
			</N8nText>
			<N8nItemGroup as="ul">
				<N8nItem
					v-for="row in rows"
					:key="row.project.id"
					orientation="auto"
					stack-below="compact"
					:class="$style.row"
					:data-project-id="row.project.id"
					data-test-id="workflow-sharing-user"
				>
					<template #media>
						<N8nAvatar
							:class="{ [$style.dimmed]: row.isRemoved }"
							:first-name="row.firstName"
							:last-name="row.lastName"
						/>
					</template>
					<template #content>
						<div :class="$style.name">
							<N8nText tag="bdi" bold step="sm" :color="row.isRemoved ? 'text-light' : 'text-dark'">
								{{ row.title }}
							</N8nText>
							<N8nText v-if="row.isViewer" step="sm" color="text-light" :class="$style.viewer">
								{{ i18n.baseText('workflows.shareModal.list.you') }}
							</N8nText>
						</div>
						<N8nText v-if="row.email" step="sm" color="text-light" :class="$style.name">
							<bdi>{{ row.email }}</bdi>
						</N8nText>
					</template>
					<template #actions>
						<div :class="[$style.trailing, { [$style.withRemove]: !props.readonly }]">
							<N8nText step="sm" color="text-light">{{ row.accessText }}</N8nText>
							<!-- The key gives Undo its own element, so screen readers announce it on focus. -->
							<N8nTooltip
								v-if="!props.readonly"
								:key="row.isRemoved ? 'undo' : 'remove'"
								as-child
								:content="
									i18n.baseText(
										row.isRemoved
											? 'workflows.shareModal.list.undo'
											: 'projects.sharing.removeAccess',
									)
								"
								placement="top"
							>
								<N8nButton
									:class="{ [$style.remove]: !row.isRemoved }"
									variant="outline"
									icon-only
									native-type="button"
									:icon="row.isRemoved ? 'undo-2' : 'trash-2'"
									:disabled="props.disabled"
									:aria-label="
										i18n.baseText(
											row.isRemoved
												? 'workflows.shareModal.list.undo.ariaLabel'
												: 'workflows.shareModal.list.delete.ariaLabel',
											{ interpolate: { name: row.accessibleName } },
										)
									"
									:data-test-id="
										row.isRemoved ? 'workflow-sharing-undo' : 'workflow-sharing-remove'
									"
									@click="row.isRemoved ? restore(row.project) : remove(row.project)"
								/>
							</N8nTooltip>
						</div>
					</template>
				</N8nItem>
			</N8nItemGroup>
		</section>
	</div>
</template>

<style lang="scss" module>
.list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.users {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.heading {
	margin: 0;
}

// Wrap long names. An ellipsis would hide who gets access.
.name {
	overflow-wrap: anywhere;
}

.viewer {
	margin-inline-start: var(--spacing--4xs);
}

.trailing {
	display: grid;
	// In a narrow dialog the actions take their own line: text at the start, button at the end.
	flex: 1;
	justify-content: space-between;
	align-items: center;
	justify-items: end;
	column-gap: var(--spacing--2xs);
	white-space: nowrap;
}

// Reserve the remove column in every row, so the access labels end on one line.
.withRemove {
	grid-template-columns: auto var(--height--md);
}

// Only the person dims. Undo and the access text stay readable.
.dimmed {
	opacity: 0.4;
	filter: grayscale(1);
}

.remove {
	opacity: 0;
}

.row:hover .remove,
.row:focus-within .remove {
	opacity: 1;
}

@media (hover: none) {
	.remove {
		opacity: 1;
	}
}
</style>
