<script setup lang="ts">
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nText,
	N8nTooltip,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import type { PromotionEnvironmentProject } from '../promotionsSettings.api';

/** A project the user can't pick carries the reason, which shows on hover. */
export type PromotionProjectOption = PromotionEnvironmentProject & { disabledReason?: string };
export type PromotionProjectPage = { items: PromotionProjectOption[]; total: number };

const props = defineProps<{
	environmentName: string;
	project?: PromotionEnvironmentProject;
	/** Loads one page of projects that match the search. `skip` counts the projects shown so far. */
	fetchPage: (search: string, skip: number) => Promise<PromotionProjectPage>;
	/** Why the user can't pick a project here. Disables the trigger and shows on hover. */
	lockedReason?: string;
	disabled?: boolean;
}>();

const emit = defineEmits<{ select: [project: PromotionEnvironmentProject | undefined] }>();

const i18n = useI18n();

const NO_PROJECT = '__no-project__';

const open = ref(false);
const search = ref('');
const projects = ref<PromotionProjectOption[]>([]);
const total = ref(0);
const loading = ref(false);
const loadingMore = ref(false);
// A slow page for an old search must not replace the page of the current search.
let request = 0;

const noneLabel = computed(() =>
	i18n.baseText('settings.promotions.projectEnvironments.project.none'),
);

const items = computed<Array<DropdownMenuItemProps<string>>>(() => {
	// While the user searches, the list shows only matching projects.
	if (search.value) {
		return projects.value.map((project) => ({
			id: project.id,
			label: project.name,
			checked: project.id === props.project?.id,
			disabled: !!project.disabledReason,
			hoverTooltip: project.disabledReason,
		}));
	}
	// The current project stays at the top, so a long list never hides it.
	const current = props.project;
	const others = projects.value.filter((project) => project.id !== current?.id);
	return [
		{ id: NO_PROJECT, label: noneLabel.value, checked: !current },
		...(current ? [{ id: current.id, label: current.name, checked: true }] : []),
		...others.map((project, index) => ({
			id: project.id,
			label: project.name,
			divided: index === 0,
			disabled: !!project.disabledReason,
			hoverTooltip: project.disabledReason,
		})),
	];
});

async function load(append: boolean) {
	const current = ++request;
	if (append) loadingMore.value = true;
	else loading.value = true;
	try {
		const page = await props.fetchPage(search.value, append ? projects.value.length : 0);
		if (current !== request) return;
		projects.value = append ? [...projects.value, ...page.items] : page.items;
		total.value = page.total;
	} finally {
		if (current === request) {
			loading.value = false;
			loadingMore.value = false;
		}
	}
}

async function onOpen(value: boolean) {
	open.value = value;
	if (!value) return;
	search.value = '';
	await load(false);
}

async function onSearch(term: string) {
	search.value = term.trim();
	await load(false);
}

async function onLoadMore() {
	if (loadingMore.value || projects.value.length >= total.value) return;
	await load(true);
}

function onSelect(id: string) {
	if (id === NO_PROJECT) {
		if (props.project) emit('select', undefined);
		return;
	}
	if (id === props.project?.id) return;
	const picked = projects.value.find((project) => project.id === id);
	if (!picked) return;
	emit('select', { id: picked.id, name: picked.name });
}
</script>

<template>
	<N8nTooltip :disabled="!lockedReason" placement="top">
		<template #content>{{ lockedReason }}</template>
		<!-- A disabled trigger gets no hover events, so the wrapper takes them. -->
		<span :class="{ [$style.locked]: !!lockedReason }">
			<N8nDropdownMenu
				:model-value="open"
				:items="items"
				searchable
				:search-placeholder="
					i18n.baseText('settings.promotions.projectEnvironments.project.search')
				"
				:search-debounce="300"
				:loading="loading"
				:has-more="projects.length < total"
				:loading-more="loadingMore"
				:disabled="disabled || !!lockedReason"
				placement="bottom-start"
				max-height="min(var(--reka-dropdown-menu-content-available-height), calc(var(--spacing--5xl) * 2))"
				data-test-id="promotion-project-picker"
				@update:model-value="onOpen"
				@search="onSearch"
				@load-more="onLoadMore"
				@select="onSelect"
			>
				<template #trigger>
					<N8nButton
						variant="ghost"
						size="small"
						:class="$style.trigger"
						:disabled="disabled || !!lockedReason"
						:aria-label="
							i18n.baseText('settings.promotions.projectEnvironments.project.label', {
								interpolate: { environment: environmentName },
							})
						"
						data-test-id="promotion-project-picker-trigger"
					>
						<span :class="[$style.label, { [$style.placeholder]: !project }]">
							{{ project?.name ?? noneLabel }}
						</span>
						<N8nIcon icon="chevron-down" size="small" />
					</N8nButton>
				</template>
				<template #empty>
					<N8nText :class="$style.empty" size="small" color="text-light">
						{{ i18n.baseText('settings.promotions.projectEnvironments.project.empty') }}
					</N8nText>
				</template>
			</N8nDropdownMenu>
		</span>
	</N8nTooltip>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

/* Plain text with a chevron, like the inline selects on the Policies page. */
.trigger.trigger {
	max-width: 100%;
	gap: var(--spacing--4xs);
	font-weight: var(--font-weight--regular);
}

.label {
	min-width: 0;
	@include utils.utils-ellipsis;
}

.placeholder {
	color: var(--color--text--tint-1);
}

.locked {
	display: inline-flex;
	max-width: 100%;

	> * {
		pointer-events: none;
	}
}

.empty {
	display: block;
	padding: var(--spacing--2xs) var(--spacing--xs);
}
</style>
