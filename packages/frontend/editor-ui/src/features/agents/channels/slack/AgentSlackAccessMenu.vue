<script setup lang="ts">
import { computed, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import { ElOptionGroup } from 'element-plus';
import type { AgentHitlOption } from '@n8n/api-types';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { N8nText } from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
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

const { projectId, agentId, credentialId, label, disabled } = defineProps<{
	projectId: string;
	agentId?: string;
	credentialId: string;
	label: string;
	disabled?: boolean;
}>();
const recipients = defineModel<Recipient[]>();

const i18n = useI18n();
const api = useRootStore().restApiContext;
const PAGE_SIZE = 20;
const FULL_MENU_HEIGHT = 320;
const RETRY = { key: 'retry' };
const LOAD_MORE = { key: 'load-more' };
const open = ref(false);
const cache = new Map<string, RecipientPage>();
const page = shallowRef<RecipientPage>();
const select = useTemplateRef('select');
let scrollArea: HTMLElement | undefined;

// Match the approval select, but choose the side with room for a full page
// before Slack responds so the dropdown does not flip when results arrive.
const popperOptions: NonNullable<InstanceType<typeof N8nSelect>['$props']['popperOptions']> = {
	strategy: 'fixed',
	modifiers: [
		{ name: 'flip', enabled: false },
		{
			name: 'placeSlackAccessMenu',
			enabled: true,
			phase: 'beforeRead',
			fn: ({ state }) => {
				const { top, bottom } = state.elements.reference.getBoundingClientRect();
				const below = window.innerHeight - bottom;
				state.placement = below < FULL_MENU_HEIGHT && below < top ? 'top' : 'bottom';
			},
		},
	],
};

function toOption(recipient: Recipient) {
	const { id, kind, name } = recipient;
	return {
		key: `${kind}:${id}`,
		label: kind === 'channel' && !name.startsWith('#') ? `#${name}` : name,
		recipient,
	};
}

const selected = computed(() => (recipients.value ?? []).map(toOption));
const placeholder = computed(() =>
	recipients.value === undefined
		? i18n.baseText('agents.channels.slack.settings.chatAccessAnyone')
		: i18n.baseText('agents.channels.slack.settings.chatAccessRestricted'),
);

function visibleOptions(entry: RecipientPage) {
	return entry.options.filter(
		(row) => !recipients.value?.some(({ id, kind }) => row.id === id && row.kind === kind),
	);
}

const options = computed(() =>
	page.value ? visibleOptions(page.value).slice(0, page.value.target).map(toOption) : [],
);
const groups = computed(() =>
	[
		{ label: i18n.baseText('agents.hitl.people'), kind: 'user' },
		{ label: i18n.baseText('agents.hitl.channels'), kind: 'channel' },
	]
		.map(({ label: groupLabel, kind }) => ({
			label: groupLabel,
			options: options.value.filter((option) => option.recipient.kind === kind),
		}))
		.filter((group) => group.options.length),
);
const hasMore = computed(
	() => page.value && (page.value.hasMore || visibleOptions(page.value).length > page.value.target),
);

async function load(entry = page.value) {
	if (
		!entry ||
		entry !== page.value ||
		!open.value ||
		disabled ||
		!agentId ||
		entry.loading ||
		!entry.hasMore
	)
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

function showPage(query: string, debounce = false) {
	const key = query.trim().slice(0, 200);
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
	if (page.value !== entry && scrollArea) scrollArea.scrollTop = 0;
	page.value = entry;
	if (debounce) void search(entry);
	else void load(entry);
}

watch([open, () => projectId, () => agentId, () => credentialId], () => {
	cache.clear();
	page.value = undefined;
	if (open.value && !disabled) showPage('');
});

watch(recipients, () => {
	if (!page.value?.failure) void load();
});

function loadMore() {
	const entry = page.value;
	if (!entry || entry.loading || entry.failure || !hasMore.value) return;
	entry.target += PAGE_SIZE;
	void load(entry);
}

function onScroll(event: Event) {
	const target = event.target;
	if (!(target instanceof HTMLElement) || target.scrollHeight <= target.clientHeight) return;
	scrollArea = target;
	if (target.scrollHeight - target.scrollTop - target.clientHeight < 40) loadMore();
}

function updateSelection(value: unknown) {
	if (disabled || !Array.isArray(value)) return;
	// Selected rows disappear. Do not leave Enter pointed at the next row.
	const innerSelect = select.value?.innerSelect;
	if (innerSelect) innerSelect.hoverIndex = -1;
	const keys = new Set(
		value.map((item: unknown) =>
			item && typeof item === 'object' && 'key' in item ? item.key : undefined,
		),
	);
	if (keys.has(RETRY.key)) {
		void load();
		return;
	}
	if (keys.has(LOAD_MORE.key)) {
		loadMore();
		return;
	}
	const next = [...selected.value, ...options.value]
		.filter(({ key }) => keys.has(key))
		.map(({ recipient }) => recipient);
	recipients.value = next.length ? next : undefined;
}
</script>

<template>
	<div :class="$style.field" @scroll.capture="onScroll">
		<N8nSelect
			id="slack-chat-access-picker"
			ref="select"
			:model-value="selected"
			value-key="key"
			:aria-label="label"
			:placeholder="placeholder"
			:disabled="disabled"
			:teleported="false"
			:popper-options="popperOptions"
			:filter-method="(query: string) => open && showPage(query, true)"
			size="medium"
			multiple
			filterable
			reserve-keyword
			@visible-change="open = $event"
			@update:model-value="updateSelection"
		>
			<ElOptionGroup v-for="group in groups" :key="group.label" :label="group.label">
				<N8nOption
					v-for="option in group.options"
					:key="option.key"
					:value="option"
					:label="option.label"
				/>
			</ElOptionGroup>
			<N8nOption v-if="page?.failure" :value="RETRY" :label="i18n.baseText('generic.retry')" />
			<N8nOption
				v-else-if="options.length && hasMore && !page?.loading"
				:value="LOAD_MORE"
				:label="i18n.baseText('agents.hitl.loadMore')"
			/>
			<template #empty>
				<div v-if="!options.length && !page?.failure" :class="$style.status" role="status">
					<N8nText size="small" color="text-light">
						{{
							i18n.baseText(
								!page || page.loading || hasMore
									? 'agents.hitl.loading'
									: 'agents.channels.slack.settings.chatAccessNoResults',
							)
						}}
					</N8nText>
				</div>
			</template>
			<template #footer>
				<div :class="$style.status">
					<template v-if="page?.failure">
						<N8nText size="small" color="text-light" role="status">
							{{
								i18n.baseText(
									page.failure === 'rateLimited'
										? 'agents.channels.slack.settings.chatAccessRateLimited'
										: 'agents.channels.slack.settings.chatAccessLoadFailed',
								)
							}}
						</N8nText>
					</template>
					<N8nText
						v-else-if="page?.loading && options.length"
						size="small"
						color="text-light"
						role="status"
					>
						{{ i18n.baseText('agents.hitl.loading') }}
					</N8nText>
				</div>
			</template>
		</N8nSelect>
	</div>
</template>

<style module lang="scss">
.field {
	width: 100%;
}

.status {
	padding: var(--spacing--2xs) var(--spacing--xs);

	&:empty {
		display: none;
	}
}
</style>
