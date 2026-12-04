<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { N8nDropdownMenu, N8nIcon, N8nText, type DropdownMenuItemProps } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import ProjectIcon from '@/features/collaboration/projects/components/ProjectIcon.vue';
import type { AppNavFavorite, AppNavLink, AppNavProject } from './useAppNavigation';

const props = defineProps<{
	/** The project the panel shows */
	project: AppNavProject;
	projects: AppNavProject[];
	/** Listed first, as in the rail. A starred project is listed here, not under Projects. */
	favorites: AppNavFavorite[];
	/** Show the row that creates a project */
	showCreate: boolean;
	/** Why the user can't create a project now; the row is then disabled */
	createDisabledReason?: string;
}>();

const emit = defineEmits<{
	select: [project: AppNavProject];
	/** A starred page, such as a workflow */
	open: [link: AppNavLink];
	create: [];
	'update:open': [open: boolean];
}>();

defineOptions({ name: 'ProjectSwitcher' });

const CREATE_ID = '__create-project';
const NO_MATCH_ID = '__no-match';
const FAVORITES_HEADER_ID = '__favorites';
const PROJECTS_HEADER_ID = '__projects';

const i18n = useI18n();
const isOpen = ref(false);
const query = ref('');

watch(isOpen, (open) => {
	if (!open) query.value = '';
	emit('update:open', open);
});

const items = computed<Array<DropdownMenuItemProps<string>>>(() => {
	const term = query.value.trim().toLocaleLowerCase();
	const isMatch = (label: string) => term === '' || label.toLocaleLowerCase().includes(term);
	const starred = new Set(props.favorites.flatMap((favorite) => favorite.projectId ?? []));
	const favorites = props.favorites.filter((favorite) => isMatch(favorite.label));
	// Personal first, then the team projects that are not starred.
	const projects = props.projects.filter(
		(project) => !starred.has(project.id) && isMatch(project.label),
	);

	const result: Array<DropdownMenuItemProps<string>> = [];
	const addHeader = (id: string, label: string) =>
		result.push({ id, label, header: true, divided: result.length > 0 });
	if (favorites.length > 0) {
		addHeader(FAVORITES_HEADER_ID, i18n.baseText('favorites.menu.title'));
		for (const favorite of favorites) {
			result.push({
				id: favorite.id,
				label: favorite.label,
				icon: favorite.icon,
				checked: favorite.projectId === props.project.id,
				testId: 'app-nav-project-switcher-favorite',
			});
		}
	}
	if (projects.length > 0) {
		addHeader(PROJECTS_HEADER_ID, i18n.baseText('projects.menu.title'));
		for (const project of projects) {
			result.push({
				id: project.id,
				label: project.label,
				icon: project.icon,
				checked: project.id === props.project.id,
				testId: 'app-nav-project-switcher-item',
			});
		}
	}
	if (result.length === 0) {
		result.push({
			id: NO_MATCH_ID,
			label: i18n.baseText('appNavigation.projectSwitcher.empty'),
			header: true,
		});
	}
	if (props.showCreate) {
		result.push({
			id: CREATE_ID,
			label: i18n.baseText('projects.menu.create.project'),
			icon: { type: 'icon', value: 'plus' },
			disabled: props.createDisabledReason !== undefined,
			hoverTooltip: props.createDisabledReason,
			divided: true,
			testId: 'app-nav-project-switcher-create',
		});
	}
	return result;
});

function onSelect(id: string) {
	if (id === CREATE_ID) {
		emit('create');
		return;
	}
	const favorite = props.favorites.find((entry) => entry.id === id);
	if (favorite?.link) {
		emit('open', favorite.link);
		return;
	}
	const projectId = favorite?.projectId ?? id;
	const project = props.projects.find((entry) => entry.id === projectId);
	if (project && project.id !== props.project.id) emit('select', project);
}
</script>

<template>
	<!-- With a trigger of its own, such as a breadcrumb's chevron, the switcher is no heading. -->
	<component :is="$slots.trigger ? 'span' : 'h2'" :class="!$slots.trigger && $style.heading">
		<N8nDropdownMenu
			v-model="isOpen"
			:items="items"
			placement="bottom-start"
			searchable
			:search-placeholder="i18n.baseText('appNavigation.projectSwitcher.search')"
			max-height="360px"
			:extra-popper-class="$style.menu"
			content-test-id="app-nav-project-switcher-menu"
			@search="query = $event"
			@select="onSelect"
		>
			<template #trigger>
				<slot name="trigger">
					<button
						type="button"
						:class="$style.trigger"
						:title="project.label"
						:aria-label="
							i18n.baseText('appNavigation.projectSwitcher.label', {
								interpolate: { project: project.label },
							})
						"
						data-test-id="app-nav-project-switcher"
					>
						<ProjectIcon
							:icon="project.icon"
							size="small"
							border-less
							color="text-dark"
							:class="$style.icon"
						/>
						<N8nText tag="span" size="large" bold color="text-dark" :class="$style.label">
							{{ project.label }}
						</N8nText>
						<N8nIcon icon="chevron-down" size="small" :class="$style.chevron" />
					</button>
				</slot>
			</template>
		</N8nDropdownMenu>
	</component>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/focus';
@use '@n8n/design-system/css/mixins/utils';

// Match the panel width in `appNavigation.constants.ts`.
$panel-width: 240px;

.heading {
	display: flex;
	flex: 1;
	min-width: 0;
	margin: 0;
}

.trigger {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
	max-width: 100%;
	height: var(--spacing--xl);
	padding: var(--spacing--4xs);
	padding-inline-end: var(--spacing--3xs);
	// Starts where the rows below start, so the project icon sits in their icon column.
	margin-inline-start: calc(var(--spacing--2xs) - var(--spacing--sm));
	border: none;
	border-radius: var(--radius);
	background-color: transparent;
	color: var(--text-color);
	// The icon sizes itself from the font: the rows' size, not the heading's, so it matches
	// their icons. The label sets its own size.
	font: inherit;
	font-size: var(--font-size--sm);
	text-align: start;
	cursor: pointer;
	transition: background-color var(--duration--snappy) var(--easing--ease-out);

	&:hover,
	&[data-state='open'] {
		background-color: var(--background--hover);
	}

	@include focus.focus-visible-ring;
}

.icon {
	flex: none;
	width: var(--spacing--lg);
}

.label {
	min-width: 0;
	@include utils.utils-ellipsis;
}

.chevron {
	flex: none;
	color: var(--text-color--subtler);
	transition:
		transform var(--duration--snappy) var(--easing--ease-out),
		color var(--duration--snappy) var(--easing--ease-out);

	.trigger:hover &,
	.trigger[data-state='open'] & {
		color: var(--text-color--subtle);
	}

	.trigger[data-state='open'] & {
		transform: rotate(180deg);
	}
}

// As wide as the rows of the panel, so the menu reads as part of it.
.menu {
	min-width: calc(#{$panel-width} - 2 * var(--spacing--2xs));
}

@media (prefers-reduced-motion: reduce) {
	.trigger,
	.chevron {
		transition: none;
	}
}
</style>
