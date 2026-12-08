<script setup lang="ts">
import { computed, watch } from 'vue';
import { useLocalStorage } from '@vueuse/core';
import {
	N8nIcon,
	N8nIconButton,
	N8nMenuItem,
	N8nScrollArea,
	N8nText,
	N8nTooltip,
	type IMenuItem,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import ProjectIcon from '@/features/collaboration/projects/components/ProjectIcon.vue';
import type { AppNavLink, AppNavProject } from './useAppNavigation';
import { useProjectPinDrag } from './useProjectPinDrag';

const props = defineProps<{
	projects: AppNavProject[];
	/** Show the row that creates a project */
	showCreate: boolean;
	/** Why the user can't create a project now; the row is then disabled */
	createDisabledReason?: string;
}>();

const emit = defineEmits<{
	navigate: [link: AppNavLink, event?: Event];
	create: [];
	togglePin: [project: AppNavProject];
}>();

const i18n = useI18n();
const { startDrag, endDrag } = useProjectPinDrag();

// The open projects stay open across reloads, like the folders of a file tree.
const expandedIds = useLocalStorage<string[]>('appNavigation.expandedProjects', []);
const expanded = computed(() => new Set(expandedIds.value));

function toggle(projectId: string) {
	expandedIds.value = expanded.value.has(projectId)
		? expandedIds.value.filter((id) => id !== projectId)
		: [...expandedIds.value, projectId];
}

// The project of the open page opens, so its current page shows.
const currentProjectId = computed(() => props.projects.find((project) => project.isCurrent)?.id);
watch(
	currentProjectId,
	(projectId) => {
		if (projectId && !expanded.value.has(projectId)) {
			expandedIds.value = [...expandedIds.value, projectId];
		}
	},
	{ immediate: true },
);

const createItem = computed<IMenuItem>(() => ({
	id: 'create-project',
	label: i18n.baseText('projects.menu.create.project'),
	icon: 'plus',
	disabled: props.createDisabledReason !== undefined,
	disabledReason: props.createDisabledReason,
}));

const toMenuItem = (link: AppNavLink): IMenuItem => ({
	id: link.id,
	label: link.label,
	icon: link.icon,
	preview: link.preview,
	route: link.to ? { to: link.to } : undefined,
});

function onDragStart(event: DragEvent, project: AppNavProject) {
	startDrag(event, { id: project.id, label: project.label, icon: project.icon });
}
</script>

<template>
	<N8nScrollArea :class="$style.scroll">
		<nav
			:class="$style.list"
			:aria-label="i18n.baseText('projects.menu.title')"
			data-test-id="app-nav-projects-list"
		>
			<N8nMenuItem
				v-if="showCreate"
				:item="createItem"
				data-test-id="app-nav-projects-create"
				@click="emit('create')"
			/>
			<div
				v-for="project in projects"
				:key="project.id"
				:class="$style.project"
				data-test-id="app-nav-projects-project"
				:data-project-id="project.id"
				:data-current="project.isCurrent"
			>
				<!-- Only the row drags, so a drag of a page link below it pins nothing. -->
				<div
					:class="$style.projectRow"
					:draggable="!project.isPersonal"
					data-test-id="app-nav-projects-row"
					@dragstart="!project.isPersonal && onDragStart($event, project)"
					@dragend="endDrag"
				>
					<button
						type="button"
						:class="$style.projectToggle"
						:aria-expanded="expanded.has(project.id)"
						data-test-id="app-nav-projects-toggle"
						@click="toggle(project.id)"
					>
						<ProjectIcon
							:icon="project.icon"
							size="small"
							border-less
							color="text-light"
							:class="$style.projectIcon"
						/>
						<N8nText :class="$style.projectLabel" color="text-base">{{ project.label }}</N8nText>
						<N8nIcon
							icon="chevron-right"
							size="small"
							:class="[$style.chevron, { [$style.chevronOpen]: expanded.has(project.id) }]"
						/>
					</button>
					<N8nTooltip
						v-if="!project.isPersonal"
						:content="
							project.isPinned
								? i18n.baseText('appNavigation.projects.unpin')
								: i18n.baseText('appNavigation.projects.pin')
						"
						placement="right"
						:show-after="500"
					>
						<N8nIconButton
							:class="$style.pin"
							variant="ghost"
							size="mini"
							icon-size="medium"
							:icon="project.isPinned ? 'pin-filled' : 'pin'"
							:aria-label="
								project.isPinned
									? i18n.baseText('appNavigation.projects.unpin')
									: i18n.baseText('appNavigation.projects.pin')
							"
							data-test-id="app-nav-projects-pin"
							@click="emit('togglePin', project)"
						/>
					</N8nTooltip>
				</div>
				<div v-if="expanded.has(project.id)" :class="$style.pages">
					<div
						v-for="link in project.links"
						:key="link.id"
						data-test-id="app-nav-link"
						:data-active="link.active"
						@click="emit('navigate', link, $event)"
					>
						<N8nMenuItem
							:item="toMenuItem(link)"
							:active="link.active"
							active-state="manual"
							scroll-label-on-overflow
						/>
					</div>
				</div>
			</div>
		</nav>
	</N8nScrollArea>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/utils';

.scroll {
	flex: 1;
	min-height: 0;
}

.list {
	display: flex;
	flex-direction: column;
	// Space between the projects, so each reads as its own group.
	gap: var(--spacing--2xs);
	padding: var(--spacing--4xs) var(--spacing--2xs) var(--spacing--sm);
}

.project {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.projectRow {
	position: relative;
	display: flex;
	align-items: center;

	&:hover .pin,
	.pin:focus-visible {
		opacity: 1;
	}

	&[draggable='true'] .projectToggle {
		cursor: grab;
	}
}

.projectToggle {
	display: flex;
	align-items: center;
	width: 100%;
	min-width: 0;
	// The same box as a menu item, so the project icons line up with the icons of the rows.
	height: var(--spacing--xl);
	gap: var(--spacing--4xs);
	// Room for the pin button at the end of the row.
	padding: var(--spacing--4xs) var(--spacing--lg) var(--spacing--4xs) var(--spacing--4xs);
	border: var(--border-width, 1px) solid transparent;
	border-radius: var(--radius);
	background: none;
	color: var(--text-color);
	// A button sets its own font; the icon sizes itself from the font, like the menu icons.
	font: inherit;
	text-align: start;
	cursor: pointer;

	&:hover {
		background-color: var(--background--hover);
	}

	// A project row is a heading for its pages, never the current row, so it takes the
	// secondary colors of the other rows. Hover brings the label up, like a menu item.
	&:hover .projectLabel {
		color: var(--text-color);
	}

	@include focus.focus-visible-ring-offset;
}

.projectIcon {
	flex: none;
	width: var(--spacing--lg);
}

.projectLabel {
	min-width: 0;
	line-height: var(--font-size--lg);
	@include utils.utils-ellipsis;
}

.chevron {
	flex: none;
	color: var(--text-color--subtler);
	transition: transform var(--duration--snappy) var(--easing--ease-out);
}

.chevronOpen {
	transform: rotate(90deg);
}

.pin {
	position: absolute;
	top: 50%;
	inset-inline-end: var(--spacing--4xs);
	transform: translateY(-50%);
	opacity: 0;
	color: var(--text-color--subtler);
}

@media (hover: none) {
	.pin {
		opacity: 1;
	}
}

// The pages sit under their project, like the items of a folder.
.pages {
	padding-inline-start: var(--spacing--sm);
}

@media (prefers-reduced-motion: reduce) {
	.chevron {
		transition: none;
	}
}
</style>
