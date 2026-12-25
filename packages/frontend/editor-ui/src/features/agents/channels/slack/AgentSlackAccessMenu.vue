<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElOption, ElOptionGroup, type ElSelect } from 'element-plus';
import { N8nText } from '@n8n/design-system';
import { N8nOption, N8nSelect } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	getSlackAccessOptions,
	loadSlackAccessOptions,
	type SlackAccessRecipient,
} from './slackAccessOptionsCache';

const { projectId, agentId, credentialId, label, disabled } = defineProps<{
	projectId: string;
	agentId?: string;
	credentialId: string;
	label: string;
	disabled?: boolean;
}>();
const recipients = defineModel<SlackAccessRecipient[]>();

const i18n = useI18n();
const router = useRouter();
const api = useRootStore().restApiContext;
const PAGE_SIZE = 20;
const FULL_MENU_HEIGHT = 320;
const RETRY = { key: 'retry' };
const LOAD_MORE = { key: 'load-more' };
const open = ref(false);
const query = ref('');
const target = ref(PAGE_SIZE);
const inventory = computed(() =>
	open.value && !disabled && agentId
		? getSlackAccessOptions(router, projectId, agentId, credentialId)
		: undefined,
);
const select = useTemplateRef('select');

// Match the approval select, but choose the side with room for a full page
// before Slack responds so the dropdown does not flip when results arrive.
const popperOptions: NonNullable<InstanceType<typeof ElSelect>['$props']['popperOptions']> = {
	strategy: 'fixed',
	modifiers: [
		{ name: 'flip', enabled: false },
		{
			name: 'placeSlackAccessMenu',
			enabled: true,
			phase: 'beforeRead',
			fn: ({
				state,
			}: {
				state: {
					elements: { reference: Pick<Element, 'getBoundingClientRect'> };
					placement: string;
				};
			}) => {
				const { top, bottom } = state.elements.reference.getBoundingClientRect();
				const below = window.innerHeight - bottom;
				state.placement = below < FULL_MENU_HEIGHT && below < top ? 'top' : 'bottom';
			},
		},
	],
};

function toOption(recipient: SlackAccessRecipient) {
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

const matches = computed(() => {
	if (!inventory.value) return [];
	const selectedKeys = new Set(selected.value.map(({ key }) => key));
	return [...inventory.value.recipients.values()].filter(
		({ id, kind, name }) =>
			!selectedKeys.has(`${kind}:${id}`) && name.toLowerCase().includes(query.value),
	);
});
const options = computed(() => {
	const people = matches.value.filter(({ kind }) => kind === 'user');
	const channels = matches.value.filter(({ kind }) => kind === 'channel');
	const peopleLimit = Math.max(target.value / 2, target.value - channels.length);
	return [
		...people.slice(0, peopleLimit),
		...channels.slice(0, target.value - Math.min(people.length, peopleLimit)),
	].map(toOption);
});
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
const hasMore = computed(() => inventory.value?.hasMore || matches.value.length > target.value);

function load() {
	const entry = inventory.value;
	if (entry && agentId) void loadSlackAccessOptions(entry, api, projectId, agentId, credentialId);
}

function search(value: string) {
	if (!open.value) return;
	query.value = value.trim().toLowerCase().replace(/^[@#]/, '');
	target.value = PAGE_SIZE;
}

watch(inventory, (entry) => {
	if (!entry) {
		query.value = '';
		target.value = PAGE_SIZE;
	} else if (!entry.loaded && !entry.failure) {
		load();
	}
});

function loadMore() {
	const entry = inventory.value;
	if (!entry || entry.loading || entry.failure || !hasMore.value) return;
	if (matches.value.length <= target.value) load();
	target.value += PAGE_SIZE;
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
	<div :class="$style.field">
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
			:filter-method="search"
			size="medium"
			multiple
			filterable
			reserve-keyword
			@visible-change="open = $event"
			@update:model-value="updateSelection"
		>
			<!-- Element Plus tracks the options present when a group mounts. -->
			<ElOptionGroup v-for="group in groups" :key="group.options[0]?.key" :label="group.label">
				<ElOption
					v-for="option in group.options"
					:key="option.key"
					:value="option"
					:label="option.label"
				/>
			</ElOptionGroup>
			<N8nOption v-if="inventory?.failure" :value="RETRY" :label="i18n.baseText('generic.retry')" />
			<N8nOption
				v-else-if="hasMore && !inventory?.loading"
				:value="LOAD_MORE"
				:label="i18n.baseText('agents.hitl.loadMore')"
			/>
			<template #empty>
				<div v-if="!options.length && !inventory?.failure" :class="$style.status" role="status">
					<N8nText size="small" color="text-light">
						{{
							i18n.baseText(
								!inventory || inventory.loading
									? 'agents.hitl.loading'
									: 'agents.channels.slack.settings.chatAccessNoResults',
							)
						}}
					</N8nText>
				</div>
			</template>
			<template #footer>
				<div :class="$style.status">
					<template v-if="inventory?.failure">
						<N8nText size="small" color="text-light" role="status">
							{{
								i18n.baseText(
									inventory.failure === 'rateLimited'
										? 'agents.channels.slack.settings.chatAccessRateLimited'
										: 'agents.channels.slack.settings.chatAccessLoadFailed',
								)
							}}
						</N8nText>
					</template>
					<N8nText
						v-else-if="inventory?.loading && options.length"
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
