<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import type { AgentHitlOption } from '@n8n/api-types';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import {
	N8nButton,
	N8nIcon,
	N8nInput,
	N8nListbox,
	N8nListboxItem,
	N8nPopover,
} from '@n8n/design-system';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { getAgentSlackAccessOptions } from '@/features/agents/composables/useAgentApi';

type Recipient = AgentHitlOption & { kind: 'channel' | 'user' };
interface RecipientPage {
	query: string;
	options: Recipient[];
	cursor?: string;
	hasMore: boolean;
	loading: boolean;
	failure?: 'loadFailed' | 'rateLimited';
	target: number;
}

const { projectId, agentId, credentialId, excludedRecipients, disabled } = defineProps<{
	projectId: string;
	agentId?: string;
	credentialId: string;
	unrestricted: boolean;
	excludedRecipients: Array<Pick<Recipient, 'id' | 'kind'>>;
	disabled?: boolean;
}>();
const emit = defineEmits<{ select: [recipient: Recipient]; allowAnyone: [] }>();
defineSlots<{ trigger: () => unknown }>();

const i18n = useI18n();
const api = useRootStore().restApiContext;
const PAGE_SIZE = 20;
const open = ref(false);
const query = ref('');
const searchArea = ref<HTMLElement>();
const list = ref<HTMLElement>();
const listboxRevision = ref(0);
const cache = new Map<string, RecipientPage>();
const page = shallowRef<RecipientPage>();

function visibleOptions(entry: RecipientPage) {
	return entry.options.filter(
		(row) => !excludedRecipients.some(({ id, kind }) => row.id === id && row.kind === kind),
	);
}

const options = computed(() =>
	page.value ? visibleOptions(page.value).slice(0, page.value.target) : [],
);
const groups = computed(() =>
	[
		{ label: i18n.baseText('agents.hitl.people'), kind: 'user' },
		{ label: i18n.baseText('agents.hitl.channels'), kind: 'channel' },
	]
		.map(({ label, kind }) => ({ label, rows: options.value.filter((row) => row.kind === kind) }))
		.filter(({ rows }) => rows.length),
);

async function load(entry = page.value) {
	if (!entry || entry !== page.value || !open.value || !agentId || entry.loading || !entry.hasMore)
		return;
	entry.loading = true;
	entry.failure = undefined;
	try {
		while (
			open.value &&
			entry === page.value &&
			entry.hasMore &&
			visibleOptions(entry).length < entry.target
		) {
			const result = await getAgentSlackAccessOptions(api, projectId, agentId, {
				credentialId,
				query: entry.query,
				cursor: entry.cursor,
			});
			for (const row of result.options) {
				if (!row.kind || entry.options.some(({ id, kind }) => id === row.id && kind === row.kind))
					continue;
				entry.options.push({ ...row, kind: row.kind });
			}
			entry.hasMore = !!result.nextCursor && result.nextCursor !== entry.cursor;
			entry.cursor = result.nextCursor;
		}
	} catch (error) {
		entry.failure =
			error instanceof ResponseError && error.httpStatusCode === 429 ? 'rateLimited' : 'loadFailed';
	} finally {
		entry.loading = false;
	}
}

const search = useDebounceFn((entry: RecipientPage) => {
	if (!entry.failure) void load(entry);
}, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));

function showPage(debounce = false) {
	const key = query.value.trim().slice(0, 200);
	let entry = cache.get(key);
	if (!entry) {
		entry = reactive<RecipientPage>({
			query: key,
			options: [],
			hasMore: true,
			loading: false,
			target: PAGE_SIZE,
		});
		cache.set(key, entry);
	}
	page.value = entry;
	if (list.value) list.value.scrollTop = 0;
	if (debounce) void search(entry);
	else void load(entry);
}

watch([open, () => projectId, () => agentId, () => credentialId], () => {
	cache.clear();
	page.value = undefined;
	query.value = '';
	if (open.value) showPage();
});
watch(
	() => excludedRecipients,
	() => {
		if (!page.value?.failure) void load();
	},
);

function setQuery(value: string | number) {
	query.value = String(value);
	showPage(true);
}

function onScroll(event: Event) {
	const target = event.currentTarget;
	const entry = page.value;
	if (
		entry &&
		(entry.hasMore || visibleOptions(entry).length > entry.target) &&
		!entry.loading &&
		!entry.failure &&
		target instanceof HTMLElement &&
		target.scrollHeight - target.scrollTop - target.clientHeight < 40
	) {
		entry.target += PAGE_SIZE;
		void load(entry);
	}
}

function choose(row: Recipient, event: Event) {
	event.preventDefault();
	if (disabled) return;
	const focused = event.target === document.activeElement;
	emit('select', row);
	if (focused) {
		// The selected row disappears. Clear the listbox's reference to that row.
		listboxRevision.value++;
		void nextTick(() => searchArea.value?.querySelector('input')?.focus({ preventScroll: true }));
	}
}

function chooseAnyone(event: Event) {
	event.preventDefault();
	if (!disabled) emit('allowAnyone');
}
</script>

<template>
	<N8nPopover
		v-model:open="open"
		:teleported="false"
		align="end"
		position-strategy="fixed"
		:enable-scrolling="false"
		:enable-slide-in="false"
	>
		<template #trigger><slot name="trigger" /></template>
		<template #content>
			<div :class="$style.destination">
				<div ref="searchArea" :class="$style.search">
					<N8nInput
						:model-value="query"
						:maxlength="200"
						:placeholder="i18n.baseText('generic.search')"
						:aria-label="i18n.baseText('generic.search')"
						@update:model-value="setQuery"
					/>
				</div>
				<div ref="list" :class="$style.results" @scroll="onScroll">
					<N8nListbox
						:key="listboxRevision"
						:label="i18n.baseText('agents.channels.slack.settings.chatAccess')"
						:model-value="unrestricted ? 'anyone' : undefined"
						:disabled="disabled"
					>
						<div :class="$style.group">
							<N8nListboxItem value="anyone" :disabled="disabled" @select="chooseAnyone">
								{{ i18n.baseText('agents.channels.slack.settings.chatAccessAnyone') }}
								<template v-if="unrestricted" #trailing>
									<N8nIcon icon="check" aria-hidden="true" />
								</template>
							</N8nListboxItem>
						</div>
						<div
							v-for="group in groups"
							:key="group.label"
							:class="$style.group"
							role="group"
							:aria-label="group.label"
						>
							<div :class="$style.caption" aria-hidden="true">{{ group.label }}</div>
							<N8nListboxItem
								v-for="row in group.rows"
								:key="row.id"
								:value="`${row.kind}:${row.id}`"
								:disabled="disabled"
								@select="choose(row, $event)"
							>
								<template #leading>
									<N8nIcon :icon="row.kind === 'channel' ? 'hash' : 'user'" aria-hidden="true" />
								</template>
								{{ row.kind === 'channel' ? row.name.replace(/^#/, '') : row.name }}
							</N8nListboxItem>
						</div>
					</N8nListbox>
					<div v-if="page?.loading" :class="$style.caption" role="status">
						{{ i18n.baseText('agents.hitl.loading') }}
					</div>
					<div v-else-if="!page?.failure && !groups.length" :class="$style.caption">
						{{ i18n.baseText('agents.channels.slack.settings.chatAccessNoResults') }}
					</div>
				</div>
				<div v-if="page?.failure">
					<div :class="$style.caption" role="status">
						{{
							i18n.baseText(
								page.failure === 'rateLimited'
									? 'agents.channels.slack.settings.chatAccessRateLimited'
									: 'agents.channels.slack.settings.chatAccessLoadFailed',
							)
						}}
					</div>
					<N8nButton variant="ghost" size="small" @click="load()">
						{{ i18n.baseText('generic.retry') }}
					</N8nButton>
				</div>
			</div>
		</template>
	</N8nPopover>
</template>

<style module lang="scss">
.destination {
	width: min(var(--spacing--5xl), calc((100vw - var(--spacing--md)) / 2));
	// Reserve room for results so the popover chooses its side before they load.
	height: min(45vh, 20rem);
	display: flex;
	flex-direction: column;
	overflow: hidden;
}
.results {
	min-height: 0;
	overflow: auto;
}
.search,
.group {
	border-bottom: var(--border);
}
.search,
.caption {
	padding: var(--spacing--2xs) var(--spacing--xs);
}
.caption {
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtler);
}
</style>
