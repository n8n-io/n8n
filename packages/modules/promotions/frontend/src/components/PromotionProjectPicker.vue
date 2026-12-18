<script setup lang="ts">
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nText,
	N8nTooltip,
	N8nVisuallyHidden,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { useI18n } from '@n8n/i18n';
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue';

import type { PromotionEnvironmentProject } from '../promotionsSettings.api';

export type PromotionProjectOption = PromotionEnvironmentProject & { disabledReason?: string };
/** `message` explains why the list offers no project, for example an unreadable repository. */
export type PromotionProjectPage = {
	items: PromotionProjectOption[];
	total: number;
	message?: string;
};

const props = defineProps<{
	environmentName: string;
	project?: PromotionEnvironmentProject;
	/** `skip` counts the projects that the list shows so far. */
	fetchPage: (search: string, skip: number) => Promise<PromotionProjectPage>;
	disabled?: boolean;
	/** Why no project can be picked. The trigger is then disabled and shows the reason. */
	lockedReason?: string;
}>();

const emit = defineEmits<{ select: [project: PromotionEnvironmentProject | undefined] }>();

const i18n = useI18n();

const NO_PROJECT = '__no-project__';

const open = ref(false);
const search = ref('');
const projects = ref<PromotionProjectOption[]>([]);
const total = ref(0);
const message = ref<string>();
const loading = ref(false);
const loadingMore = ref(false);
let request = 0;
const reasonId = useId();
const trigger = useTemplateRef<{ $el?: HTMLElement }>('trigger');
const lockedTrigger = useTemplateRef<{ $el?: HTMLElement }>('lockedTrigger');

const noneLabel = computed(() =>
	i18n.baseText('settings.promotions.projectEnvironments.project.none'),
);

const option = (project: PromotionProjectOption): DropdownMenuItemProps<string> => ({
	id: project.id,
	label: project.name,
	checked: project.id === props.project?.id,
	disabled: !!project.disabledReason,
	hoverTooltip: project.disabledReason,
});

const triggerLabel = computed(() =>
	i18n.baseText('settings.promotions.projectEnvironments.project.label', {
		interpolate: {
			project: props.project?.name ?? noneLabel.value,
			environment: props.environmentName,
		},
	}),
);

const items = computed<Array<DropdownMenuItemProps<string>>>(() => {
	if (search.value) return projects.value.map(option);
	// The current project stays at the top, so a long list never hides it.
	const current = props.project;
	const others = projects.value.filter(({ id }) => id !== current?.id);
	return [
		{ id: NO_PROJECT, label: noneLabel.value, checked: !current },
		...(current ? [option(current)] : []),
		...others.map((project, index) => ({ ...option(project), divided: index === 0 })),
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
		message.value = page.message;
	} catch {
		if (current !== request) return;
		if (!append) projects.value = [];
		total.value = projects.value.length;
		message.value = i18n.baseText('settings.promotions.projectEnvironments.project.error.projects');
	} finally {
		if (current === request) {
			loading.value = false;
			loadingMore.value = false;
		}
	}
}

// The reason can come with the first page, or after the list closed. The locked trigger
// replaces the old one, so it takes the focus when the list or the old trigger had it.
watch(
	() => props.lockedReason,
	async (reason) => {
		const hadFocus = open.value || document.activeElement === trigger.value?.$el;
		if (!reason || !hadFocus) return;
		open.value = false;
		await nextTick();
		lockedTrigger.value?.$el?.focus();
	},
);

async function onOpen(value: boolean) {
	open.value = value;
	if (!value) return;
	search.value = '';
	projects.value = [];
	await load(false);
}

async function onSearch(term: string) {
	// The menu clears its search when it closes. A closed list needs no new page.
	if (!open.value) return;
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
	if (picked && !picked.disabledReason) emit('select', { id: picked.id, name: picked.name });
}
</script>

<template>
	<template v-if="lockedReason">
		<N8nTooltip as-child placement="top">
			<template #content>{{ lockedReason }}</template>
			<N8nButton
				ref="lockedTrigger"
				variant="ghost"
				size="small"
				:class="$style.trigger"
				disabled
				focusable-when-disabled
				:aria-label="triggerLabel"
				:aria-describedby="reasonId"
				data-test-id="promotion-project-picker-trigger"
			>
				<span :class="[$style.label, { [$style.placeholder]: !project }]">
					{{ project?.name ?? noneLabel }}
				</span>
				<N8nIcon icon="chevron-down" size="small" />
			</N8nButton>
		</N8nTooltip>
		<N8nVisuallyHidden :id="reasonId">{{ lockedReason }}</N8nVisuallyHidden>
	</template>
	<N8nDropdownMenu
		v-else
		:model-value="open"
		:items="items"
		searchable
		:search-placeholder="i18n.baseText('settings.promotions.projectEnvironments.project.search')"
		:search-debounce="getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH)"
		:loading="loading"
		:has-more="projects.length < total"
		:loading-more="loadingMore"
		:disabled="disabled"
		placement="bottom-start"
		max-height="min(var(--reka-dropdown-menu-content-available-height), calc(var(--spacing--5xl) * 2))"
		@update:model-value="onOpen"
		@search="onSearch"
		@load-more="onLoadMore"
		@select="onSelect"
	>
		<template #trigger>
			<N8nButton
				ref="trigger"
				variant="ghost"
				size="small"
				:class="$style.trigger"
				:disabled="disabled"
				:aria-label="triggerLabel"
				data-test-id="promotion-project-picker-trigger"
			>
				<span :class="[$style.label, { [$style.placeholder]: !project }]">
					{{ project?.name ?? noneLabel }}
				</span>
				<N8nIcon icon="chevron-down" size="small" />
			</N8nButton>
		</template>
		<template #empty>
			<N8nText v-if="!message" :class="$style.note" size="small" color="text-light">
				{{ i18n.baseText('settings.promotions.projectEnvironments.project.empty') }}
			</N8nText>
		</template>
		<template v-if="message && !loading" #footer>
			<N8nText
				:class="[$style.note, $style.message]"
				size="small"
				color="text-light"
				role="status"
				data-test-id="promotion-project-picker-message"
			>
				{{ message }}
			</N8nText>
		</template>
	</N8nDropdownMenu>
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

.note {
	display: block;
	max-width: calc(var(--spacing--5xl) * 1.5);
	padding: var(--spacing--2xs) var(--spacing--xs);
	white-space: normal;
}

/* The message wraps to the width of the list and never widens it. */
.message {
	box-sizing: border-box;
	width: 0;
	min-width: 100%;
}
</style>
