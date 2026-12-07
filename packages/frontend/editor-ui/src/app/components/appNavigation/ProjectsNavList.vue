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
import AppNavigationDisclosure from './AppNavigationDisclosure.vue';
import type { AppNavFavorite, AppNavLink, AppNavProject } from './useAppNavigation';

/**
 * The Favorites and projects panel: the starred projects and pages, then every other project.
 * Each project opens in place to list its pages, like a folder of a file tree.
 */
const props = defineProps<{
	projects: AppNavProject[];
	favorites: AppNavFavorite[];
	/** Show the button that creates a project */
	showCreate: boolean;
	/** Why the user can't create a project now; the button then says so instead */
	createDisabledReason?: string;
}>();

const emit = defineEmits<{
	navigate: [link: AppNavLink, event?: Event];
	create: [];
	toggleFavorite: [project: AppNavProject];
	unfavorite: [link: AppNavLink];
}>();

const i18n = useI18n();

// The open projects stay open across reloads.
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

type Row = { kind: 'project'; project: AppNavProject } | { kind: 'link'; link: AppNavLink };
type Group = { id: 'favorites' | 'projects'; title: string; rows: Row[]; emptyText?: string };

/** A starred project is listed under Favorites only, as in the rail. */
const groups = computed<Group[]>(() => {
	const byId = new Map(props.projects.map((project) => [project.id, project]));
	const favoriteRows = props.favorites.flatMap<Row>((favorite) => {
		if (favorite.projectId) {
			const project = byId.get(favorite.projectId);
			return project ? [{ kind: 'project', project }] : [];
		}
		return favorite.link ? [{ kind: 'link', link: favorite.link }] : [];
	});
	const starred = new Set(props.favorites.flatMap((favorite) => favorite.projectId ?? []));
	return [
		{
			id: 'favorites',
			title: i18n.baseText('favorites.menu.title'),
			rows: favoriteRows,
			emptyText: i18n.baseText('appNavigation.favorites.empty'),
		},
		{
			id: 'projects',
			title: i18n.baseText('appNavigation.projects.all'),
			rows: props.projects
				.filter((project) => !starred.has(project.id))
				.map<Row>((project) => ({ kind: 'project', project })),
		},
	];
});

/** A shut project with its open page inside shows that the user is in it. */
const holdsOpenPage = (project: AppNavProject) =>
	!expanded.value.has(project.id) &&
	project.sections.some(
		(section) =>
			section.links.some((link) => link.active) ||
			section.disclosure?.sections.some((nested) => nested.links.some((link) => link.active)),
	);

const toMenuItem = (link: AppNavLink): IMenuItem => ({
	id: link.id,
	label: link.label,
	icon: link.icon,
	preview: link.preview,
	route: link.to ? { to: link.to } : undefined,
});

const pagesId = (projectId: string) => `app-nav-tree-${projectId}`;
</script>

<template>
	<N8nScrollArea :class="$style.scroll">
		<nav
			:class="$style.tree"
			:aria-label="i18n.baseText('appNavigation.favoritesAndProjects')"
			data-test-id="app-nav-projects-list"
		>
			<section
				v-for="group in groups"
				:key="group.id"
				:class="$style.group"
				:data-test-id="`app-nav-tree-${group.id}`"
			>
				<div :class="$style.groupHeader">
					<N8nText tag="h3" size="small" bold color="text-light" :class="$style.groupTitle">
						{{ group.title }}
					</N8nText>
					<N8nTooltip
						v-if="group.id === 'projects' && showCreate"
						:content="createDisabledReason ?? i18n.baseText('projects.menu.create.project')"
						placement="right"
						:show-after="300"
						as-child
					>
						<N8nIconButton
							variant="ghost"
							size="mini"
							icon="plus"
							icon-size="medium"
							:class="$style.groupAction"
							:aria-label="i18n.baseText('projects.menu.create.project')"
							:disabled="createDisabledReason !== undefined"
							focusable-when-disabled
							data-test-id="app-nav-projects-create"
							@click="emit('create')"
						/>
					</N8nTooltip>
				</div>
				<N8nText
					v-if="group.rows.length === 0 && group.emptyText"
					size="small"
					color="text-light"
					:class="$style.emptyText"
					data-test-id="app-nav-tree-empty"
				>
					{{ group.emptyText }}
				</N8nText>
				<template
					v-for="row in group.rows"
					:key="row.kind === 'project' ? row.project.id : row.link.id"
				>
					<div
						v-if="row.kind === 'link'"
						:class="$style.link"
						data-test-id="app-nav-link"
						:data-active="row.link.active"
						@click="emit('navigate', row.link, $event)"
					>
						<N8nMenuItem
							:item="toMenuItem(row.link)"
							:active="row.link.active"
							active-state="manual"
							scroll-label-on-overflow
						/>
						<N8nTooltip
							v-if="row.link.favorite"
							:content="i18n.baseText('favorites.remove')"
							placement="right"
							:show-after="500"
						>
							<N8nIconButton
								:class="$style.rowAction"
								variant="ghost"
								size="mini"
								icon="star-filled"
								icon-size="medium"
								:aria-label="i18n.baseText('favorites.remove')"
								:aria-pressed="true"
								data-test-id="app-nav-unfavorite"
								@click.stop.prevent="emit('unfavorite', row.link)"
							/>
						</N8nTooltip>
					</div>
					<div
						v-else
						:class="$style.project"
						data-test-id="app-nav-projects-project"
						:data-project-id="row.project.id"
						:data-current="row.project.isCurrent"
					>
						<div :class="$style.projectRow">
							<button
								type="button"
								:class="[
									$style.projectToggle,
									{
										[$style.holdsOpenPage]: holdsOpenPage(row.project),
										[$style.hasAction]: !row.project.isPersonal,
									},
								]"
								:aria-expanded="expanded.has(row.project.id)"
								:aria-controls="pagesId(row.project.id)"
								data-test-id="app-nav-projects-toggle"
								@click="toggle(row.project.id)"
							>
								<ProjectIcon
									:icon="row.project.icon"
									size="small"
									border-less
									color="text-dark"
									:class="$style.projectIcon"
								/>
								<span :class="$style.projectLabel">{{ row.project.label }}</span>
								<N8nIcon
									icon="chevron-right"
									size="small"
									:class="[$style.chevron, { [$style.chevronOpen]: expanded.has(row.project.id) }]"
								/>
							</button>
							<N8nTooltip
								v-if="!row.project.isPersonal"
								:content="
									row.project.isPinned
										? i18n.baseText('favorites.remove')
										: i18n.baseText('favorites.add')
								"
								placement="right"
								:show-after="500"
							>
								<N8nIconButton
									:class="[$style.rowAction, $style.star]"
									variant="ghost"
									size="mini"
									icon-size="medium"
									:icon="row.project.isPinned ? 'star-filled' : 'star'"
									:aria-label="
										row.project.isPinned
											? i18n.baseText('favorites.remove')
											: i18n.baseText('favorites.add')
									"
									:aria-pressed="row.project.isPinned"
									data-test-id="app-nav-projects-favorite"
									@click="emit('toggleFavorite', row.project)"
								/>
							</N8nTooltip>
						</div>
						<!-- The pages stay in the page while shut, so the project can open and shut smoothly. -->
						<div
							:id="pagesId(row.project.id)"
							:class="[$style.reveal, { [$style.revealOpen]: expanded.has(row.project.id) }]"
							:inert="!expanded.has(row.project.id) || undefined"
							data-test-id="app-nav-projects-pages"
						>
							<div :class="$style.clip">
								<div :class="$style.pages">
									<template v-for="section in row.project.sections" :key="section.id">
										<div
											v-for="link in section.links"
											:key="link.id"
											data-test-id="app-nav-link"
											:data-active="link.active"
											@click="emit('navigate', link)"
										>
											<N8nMenuItem
												:item="toMenuItem(link)"
												:active="link.active"
												active-state="manual"
												scroll-label-on-overflow
											/>
										</div>
										<AppNavigationDisclosure
											v-if="section.disclosure"
											:disclosure="section.disclosure"
											@navigate="emit('navigate', $event)"
										/>
									</template>
								</div>
							</div>
						</div>
					</div>
				</template>
			</section>
		</nav>
	</N8nScrollArea>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';

// The same timing as the settings disclosure, so every row of the tree opens alike.
$open-duration: 280ms;
$shut-duration: var(--duration--snappy);
$easing: var(--easing--ease-out-quart);

.scroll {
	flex: 1;
	min-height: 0;
}

// The same insets as the panel's own sections.
.tree {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	padding: var(--spacing--4xs) var(--spacing--2xs) var(--spacing--sm);
}

.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

// As tall as the create button, so both headings sit at the same height.
.groupHeader {
	display: flex;
	align-items: center;
	justify-content: space-between;
	min-height: var(--spacing--lg);
	padding-inline: var(--spacing--3xs) var(--spacing--4xs);
}

.groupTitle {
	margin: 0;
}

.groupAction {
	color: var(--text-color--subtler);

	&:hover,
	&:focus-visible {
		color: var(--text-color);
	}
}

.emptyText {
	display: block;
	padding: var(--spacing--4xs) var(--spacing--3xs);
}

.link,
.projectRow {
	position: relative;

	// The row's action shows on hover, over the end of the row.
	&:hover .rowAction,
	.rowAction:focus-visible {
		opacity: 1;
	}
}

.rowAction {
	position: absolute;
	top: 50%;
	inset-inline-end: var(--spacing--4xs);
	transform: translateY(-50%);
	opacity: 0;
	color: var(--text-color--subtler);
	transition: opacity var(--duration--snappy) var(--easing--ease-out);

	&:hover,
	&:focus-visible {
		color: var(--text-color);
	}
}

// The star sits before the chevron.
.star {
	inset-inline-end: calc(var(--spacing--4xs) + var(--spacing--sm) + var(--spacing--4xs));
}

@media (hover: none) {
	.rowAction {
		opacity: 1;
	}
}

/* Mirrors the N8nMenuItem box, so the project rows line up with the pages under them. */
.projectToggle {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	width: 100%;
	min-width: 0;
	height: var(--spacing--xl);
	padding: var(--spacing--4xs);
	border: var(--border-width, 1px) solid transparent;
	border-radius: var(--radius);
	background: none;
	color: var(--text-color);
	// A button sets its own font; the icon sizes itself from the font, like the menu icons.
	font: inherit;
	font-size: var(--font-size--sm);
	text-align: start;
	cursor: pointer;
	transition: background-color var(--duration--snappy) var(--easing--ease-out);

	&:hover {
		background-color: var(--background--hover);
	}

	@include focus.focus-visible-ring-offset;
}

// Room for the star before the chevron, so the name never runs under it.
.hasAction .projectLabel {
	padding-inline-end: calc(var(--spacing--lg) - var(--spacing--4xs));
}

.holdsOpenPage,
.holdsOpenPage:hover {
	background-color: var(--background--active);
}

.projectIcon {
	flex: none;
	width: var(--spacing--lg);
}

.projectLabel {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.chevron {
	flex: none;
	margin-inline-end: var(--spacing--4xs);
	color: var(--text-color--subtler);
	transition: transform $shut-duration $easing;
}

.chevronOpen {
	transform: rotate(90deg);
	transition-duration: $open-duration;
}

/* A grid row can grow from nothing to the height of what it holds, which `height` can't. */
.reveal {
	display: grid;
	grid-template-rows: 0fr;
	// Once shut, the pages are out of reach of the keyboard and of a search in the page.
	visibility: hidden;
	transition:
		grid-template-rows $shut-duration $easing,
		visibility 0s linear $shut-duration;
}

.revealOpen {
	grid-template-rows: 1fr;
	visibility: visible;
	transition:
		grid-template-rows $open-duration $easing,
		visibility 0s;
}

.clip {
	min-height: 0;
	overflow: hidden;
}

/* A rule down the side ties the pages to their project. Space under them sets the next project apart. */
.pages {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	margin: var(--spacing--5xs) 0 var(--spacing--2xs) var(--spacing--sm);
	padding-inline-start: var(--spacing--3xs);
	border-inline-start: var(--border);
	opacity: 0;
	transform: translateY(calc(var(--spacing--2xs) * -1));
	transition:
		opacity $shut-duration $easing,
		transform $shut-duration $easing;
}

.revealOpen .pages {
	opacity: 1;
	transform: none;
	transition-duration: $open-duration;
}

@media (prefers-reduced-motion: reduce) {
	.projectToggle,
	.rowAction,
	.chevron,
	.reveal,
	.pages {
		transition: none;
	}

	.pages {
		transform: none;
	}
}
</style>
