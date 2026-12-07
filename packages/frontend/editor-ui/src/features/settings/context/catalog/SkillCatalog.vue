<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
	CATALOG_CATEGORIES,
	CATALOG_REVIEWED_AT,
	SKILL_CATALOG,
	type SkillCatalogCategory,
	type SkillCatalogEntry,
	type SkillSourceListItem,
	type SkillTelemetryContext,
} from '@n8n/api-types';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useSkillTelemetry } from '@/features/settings/context/skills.telemetry';
import { useSkillScopeDisplay } from '@/features/settings/context/skills.utils';
import SkillAddedLabel from '@/features/shared/skills/SkillAddedLabel.vue';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import {
	N8nButton,
	N8nCard,
	N8nExternalLink,
	N8nHeading,
	N8nIcon,
	N8nInput,
	N8nSelect2,
	N8nText,
} from '@n8n/design-system';

const props = defineProps<{
	loading?: boolean;
	canAdd: boolean;
	projectId: string | null;
	sources?: SkillSourceListItem[];
	telemetryContext?: SkillTelemetryContext;
}>();
const emit = defineEmits<{ select: [entry: SkillCatalogEntry]; openInstalled: [id: string] }>();
const SkillCatalogDetail = defineAsyncComponent(
	async () => await import('./SkillCatalogDetail.vue'),
);
const route = useRoute();
const router = useRouter();
const skillTelemetry = useSkillTelemetry(route.query.skillsFrom);
let openedFrom: 'browse' | 'search' | 'direct' = 'direct';
const catalog = useTemplateRef<HTMLElement>('catalog');
const scrollContainer = () =>
	catalog.value?.closest<HTMLElement>('[data-settings-scroll-container]');
const catalogSkillId = computed(() => route.query.catalogSkill);
let listScrollTop = 0;
watch(
	catalogSkillId,
	(id, previousId) => {
		if (id && !previousId) listScrollTop = scrollContainer()?.scrollTop ?? 0;
	},
	// Capture the list position before the settings header changes the page height.
	{ flush: 'sync' },
);
watch(
	catalogSkillId,
	async (id, previousId) => {
		if (!id && !previousId) return;
		await nextTick();
		const scroller = scrollContainer();
		if (scroller) scroller.scrollTop = id ? 0 : listScrollTop;
		const link =
			!id && typeof previousId === 'string'
				? document.getElementById(`catalog-details-${previousId}`)
				: null;
		(link ?? catalog.value)?.focus();
	},
	{ immediate: true },
);
const selected = computed(() => SKILL_CATALOG.find((entry) => entry.id === catalogSkillId.value));
const { scopeDisplay } = useSkillScopeDisplay();
const installations = computed(() =>
	props.sources?.flatMap((source) =>
		(source.catalogSkills ?? []).map((skill) => ({
			...skill,
			projectId: source.projectId,
			label: scopeDisplay({ ...source, scope: source.projectId ? 'project' : 'instance' }).label,
		})),
	),
);
function installed(entry: SkillCatalogEntry) {
	return installations.value?.filter((skill) => skill.catalogSkillId === entry.id);
}
function catalogRoute(entry?: SkillCatalogEntry) {
	return { query: { view: 'discover', catalogSkill: entry?.id } };
}
function openDetails(entry: SkillCatalogEntry) {
	openedFrom = search.value.trim() ? 'search' : 'browse';
	void router.push(catalogRoute(entry));
}
const i18n = useI18n();
const search = ref('');
const category = ref('all');

watch(
	catalogSkillId,
	(id) => {
		const context = props.telemetryContext ?? skillTelemetry.context;
		if (!id) {
			skillTelemetry.track(TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILL_CATALOG, {
				...context,
				catalog_version: CATALOG_REVIEWED_AT,
			});
		} else if (selected.value) {
			skillTelemetry.track(TELEMETRY_EVENT.CONTEXT.USER_VIEWED_CATALOG_SKILL, {
				...context,
				catalog_skill_id: selected.value.id,
				category: selected.value.category,
				opened_from: openedFrom,
			});
		}
		openedFrom = 'direct';
	},
	{ immediate: true },
);

const categoryKeys = {
	build: 'settings.context.skills.catalog.categories.build',
	improve: 'settings.context.skills.catalog.categories.improve',
	agents: 'settings.context.skills.catalog.categories.agents',
	data: 'settings.context.skills.catalog.categories.data',
	writing: 'settings.context.skills.catalog.categories.writing',
	design: 'settings.context.skills.catalog.categories.design',
} satisfies Record<SkillCatalogCategory, BaseTextKey>;

const categories = computed(() => [
	{ value: 'all', label: i18n.baseText('settings.context.skills.catalog.all') },
	...CATALOG_CATEGORIES.map((value) => ({ value, label: i18n.baseText(categoryKeys[value]) })),
]);

const groups = computed(() => {
	const term = search.value.trim().toLocaleLowerCase();
	const matches = SKILL_CATALOG.filter(
		(entry) =>
			(category.value === 'all' || category.value === entry.category) &&
			[
				entry.id,
				entry.name.replaceAll('-', ' '),
				i18n.baseText(entry.descriptionKey),
				entry.publisher,
				entry.repository,
			].some((text) => text.toLocaleLowerCase().includes(term)),
	);
	matches.sort(
		(a, b) => CATALOG_CATEGORIES.indexOf(a.category) - CATALOG_CATEGORIES.indexOf(b.category),
	);

	return [
		{
			label: i18n.baseText('settings.context.skills.catalog.fromN8n'),
			skills: matches.filter((entry) => entry.isOfficial),
		},
		{
			label: i18n.baseText('settings.context.skills.catalog.community'),
			skills: matches.filter((entry) => !entry.isOfficial),
		},
	].filter((group) => group.skills.length > 0);
});

function installs(entry: SkillCatalogEntry) {
	return i18n.baseText('settings.context.skills.catalog.installs', {
		interpolate: { count: new Intl.NumberFormat(i18n.locale).format(entry.installs ?? 0) },
	});
}
</script>

<template>
	<section
		v-if="route.query.catalogSkill"
		ref="catalog"
		:class="$style.catalog"
		tabindex="-1"
		data-test-id="skill-catalog"
	>
		<N8nButton
			variant="ghost"
			icon="arrow-left"
			:class="$style.back"
			@click="router.push(catalogRoute())"
			>{{ i18n.baseText('settings.context.skills.catalog.back') }}</N8nButton
		>
		<SkillCatalogDetail
			v-if="selected"
			:key="selected.id"
			:entry="selected"
			:installed="installed(selected)"
			:can-add="canAdd"
			:project-id="projectId"
			:disabled="loading"
			@add="emit('select', selected)"
			@open-installed="emit('openInstalled', $event)"
		/>
		<N8nText v-else>{{ i18n.baseText('settings.context.skills.catalog.unavailable') }}</N8nText>
	</section>
	<section v-else ref="catalog" :class="$style.catalog" tabindex="-1" data-test-id="skill-catalog">
		<N8nText v-if="loading" role="status">{{ i18n.baseText('generic.loading') }}</N8nText>
		<div :class="$style.filters">
			<N8nInput
				:class="$style.searchFilter"
				v-model="search"
				size="large"
				:aria-label="i18n.baseText('settings.context.skills.catalog.search')"
				:placeholder="i18n.baseText('settings.context.skills.catalog.searchPlaceholder')"
				clearable
				data-test-id="skill-catalog-search"
			>
				<template #prefix><N8nIcon icon="search" size="medium" /></template>
			</N8nInput>
			<N8nSelect2
				:class="$style.categoryFilter"
				v-model="category"
				:items="categories"
				size="large"
				:aria-label="i18n.baseText('settings.context.skills.catalog.category')"
				data-test-id="skill-catalog-category"
			/>
		</div>
		<N8nText v-if="groups.length === 0" tag="p" data-test-id="skill-catalog-empty">
			{{ i18n.baseText('settings.context.skills.catalog.noResults') }}
		</N8nText>
		<section
			v-for="group in groups"
			:key="group.label"
			:aria-label="group.label"
			:class="$style.group"
		>
			<N8nHeading tag="h2" size="large" bold>{{ group.label }}</N8nHeading>
			<ul :class="$style.grid">
				<li v-for="entry in group.skills" :key="entry.id">
					<N8nCard hoverable :class="$style.card" :data-test-id="`skill-catalog-${entry.id}`">
						<div :class="$style.identity">
							<N8nHeading tag="h3" size="medium" bold>
								<a
									:id="`catalog-details-${entry.id}`"
									class="overlay-link"
									:class="$style.detailsLink"
									:href="router.resolve(catalogRoute(entry)).href"
									:aria-label="
										i18n.baseText('settings.context.skills.catalog.detailsFor', {
											interpolate: { name: entry.name },
										})
									"
									data-test-id="skill-catalog-details"
									:data-attr="`skill-catalog-details-${entry.id}`"
									@click.left.exact.prevent="openDetails(entry)"
									>{{ entry.name }}</a
								>
							</N8nHeading>
							<N8nText size="small" color="text-light">
								<N8nExternalLink
									:class="$style.repository"
									:href="`https://github.com/${entry.repository}`"
									inline
									size="small"
									>{{ entry.repository }}</N8nExternalLink
								>
							</N8nText>
							<N8nText size="small" color="text-light">{{
								i18n.baseText(categoryKeys[entry.category])
							}}</N8nText>
						</div>
						<N8nText tag="p" color="text-base" :class="$style.description">{{
							i18n.baseText(entry.descriptionKey)
						}}</N8nText>
						<SkillAddedLabel :scopes="installed(entry)" data-test-id="skill-catalog-installed" />
						<div :class="$style.cardFooter">
							<N8nText
								v-if="entry.installs !== undefined"
								:class="$style.installs"
								size="small"
								color="text-light"
							>
								<N8nIcon icon="download" size="medium" aria-hidden="true" />
								{{ installs(entry) }}
							</N8nText>
							<N8nText :class="$style.detailsHint" size="small" aria-hidden="true">
								{{ i18n.baseText('settings.context.skills.catalog.details') }}
								<N8nIcon icon="arrow-right" size="medium" />
							</N8nText>
						</div>
					</N8nCard>
				</li>
			</ul>
		</section>
	</section>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/common/var';
@use '@n8n/design-system/css/mixins/focus';

.back {
	align-self: start;
	margin-inline-start: calc(-1 * var(--spacing--xs));
}
.catalog,
.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
.catalog {
	gap: var(--spacing--lg);
	padding-block-end: var(--spacing--lg);
}
.filters {
	display: flex;
	flex-wrap: wrap;
	align-items: end;
	gap: var(--spacing--sm);
}
.filters > * {
	min-width: 0;
}
/* Wrap when the controls no longer fit side by side. */
.searchFilter {
	flex: 2 1 30ch;
}
.categoryFilter {
	flex: 1 1 22ch;
}
/* There is no card-width token. Leave room for metadata and the footer action. */
.grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(min(100%, 18rem), 1fr));
	gap: var(--spacing--sm);
	list-style: none;
	margin: 0;
	padding: 0;
}
.card {
	--card--padding: var(--spacing--md);
	--n8n--card-body--gap: var(--spacing--sm);

	height: 100%;
	align-items: stretch;
	position: relative;
	isolation: isolate;

	&:has(.detailsLink:focus-visible) {
		@include focus.focus-ring-with-border;
	}
}
.detailsLink {
	&,
	&:active {
		color: inherit;
	}

	&:focus-visible {
		outline: none;
	}
}

.identity {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
	overflow-wrap: anywhere;
}
.description {
	flex: 1;
	margin: 0;
}
.cardFooter {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
	margin-top: auto;
	padding-top: var(--spacing--xs);
	border-top: var(--border);
	border-color: var(--border-color--subtle);
}
.installs,
.detailsHint {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}
.installs {
	font-variant-numeric: tabular-nums;
}
.detailsHint {
	margin-inline-start: auto;
}
/* Keep the repository link above the card's details link. */
.repository {
	position: relative;
	z-index: var.$index-normal + 1;
	@include focus.focus-visible-ring-offset;
}
</style>
