<script lang="ts" setup>
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import type { ActionDropdownItem, DropdownMenuItemProps } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { InstanceAiThreadSummary, SystemAgentThreadSummary } from '@n8n/api-types';
import { useEventListener } from '@vueuse/core';
import { computed, nextTick, ref, useId, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { INSTANCE_AI_VIEW, INSTANCE_AI_THREAD_VIEW, INSTANCE_AI_THREADS_VIEW } from '../constants';
import { useInstanceAiStore } from '../instanceAi.store';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { useAssistantAgentThreadsStore } from '../assistantAgent/assistantAgentThreads.store';
import { clearPendingThreadHandoff } from '../composables/useInstanceAiHandoff';
import { useToast } from '@n8n/composables/useToast';
import ChatHistoryDropdown, {
	type ChatHistoryItemData,
} from '@/features/ai/shared/components/ChatHistoryDropdown.vue';
import { useCanExecuteAnyAgent } from '@/features/agents/composables/useAgentPermissions';
import { useAgentsN8nChatAvailable } from '@/features/agents/composables/useAgentsN8nChatAvailable';
import { useAgentsN8nChatFlag } from '@/features/agents/composables/useAgentsN8nChatFlag';
import RecentChatIcon from '@/features/agents/n8nChatPage/components/RecentChatIcon.vue';
import { useAgentN8nChatThreadsStore } from '@/features/agents/n8nChatPage/n8nChatThreads.store';
import { useMergedChatHistory } from '@/features/agents/n8nChatPage/useMergedChatHistory';
import {
	agentThreadActions,
	chatItemRoute,
	chatItemTitle,
	mergeRecentChats,
	type RecentChatItem,
} from '@/features/agents/n8nChatPage/mergeRecentChats';
import {
	AGENT_N8N_CHAT_RECENT_THREADS_LIMIT,
	RECENT_CHATS_LIMIT,
} from '@/features/agents/constants';

const props = withDefaults(
	defineProps<{
		maxHeight?: string;
		/** Scope the history shown — applied to `history.threads` before grouping, and to the
		 * Assistant agent threads in the store. */
		filter?: (thread: InstanceAiThreadSummary | SystemAgentThreadSummary) => boolean;
		/** False → selecting a row emits `select` without routing, "View all" is hidden,
		 * and deleting the active thread emits `deleted(true)` instead of navigating. Use this for an
		 * embedding host that has no thread route of its own. */
		navigate?: boolean;
		/** Falls back to the route param when omitted (the page's own use). */
		activeThreadId?: string;
		/** The assistant is actively building — rows stop being interactive so a click can't race it. */
		disabled?: boolean;
	}>(),
	{
		maxHeight: undefined,
		filter: undefined,
		navigate: true,
		activeThreadId: undefined,
		disabled: false,
	},
);

const emit = defineEmits<{
	close: [];
	select: [threadId: string];
	deleted: [wasActive: boolean];
}>();

const store = useInstanceAiStore();
const i18n = useI18n();
const router = useRouter();
const route = useRoute();
const toast = useToast();
const isAgentsN8nChatAvailable = useAgentsN8nChatAvailable();
const isChatFlagOn = useAgentsN8nChatFlag();
const canExecuteAnyAgent = useCanExecuteAnyAgent();
// An embedding host that scopes or disables navigation has no route for an agent
// thread to land on — show only the Assistant threads it asked for, same as before
// n8n Chat threads existed.
const isScoped = computed(() => Boolean(props.filter) || !props.navigate);
const agentThreadsStore = useAgentN8nChatThreadsStore();
const assistantAgentThreadsStore = useAssistantAgentThreadsStore();
const instanceAiSettingsStore = useInstanceAiSettingsStore();
const showChatIcons = computed(() => isAgentsN8nChatAvailable.value && !isScoped.value);
// Variant C keeps the row icons (the Assistant glyph) but no agent threads.
const showLeadingIcons = computed(
	() => isChatFlagOn.value && canExecuteAnyAgent.value && !isScoped.value,
);
// Falls back to the route param when omitted (the page's own use).
const activeThreadId = computed(
	() =>
		props.activeThreadId ??
		(typeof route.params.threadId === 'string' ? route.params.threadId : undefined),
);
// When n8n Chat is available, the dropdown shows the same few recent chats as the sidebar; "View all"
// leads to the full, paged list. Reads the store directly, rather than the `history` below:
// `useMergedChatHistory`'s `enabled` option needs this to be built before it hands `history`
// back.
const isRecentOnly = computed(() => showChatIcons.value && !store.threadHistory.search);
// A search merges in agent threads too (`GET /agents/v2/n8n-chat/threads` now takes
// `search`), but only on the unscoped "new chat" entry page: once an Assistant thread is
// open, or for an embedding host, search stays Assistant-only, same as `isRecentOnly` /
// `isScoped` above.
const searchesAgentThreads = computed(
	() => showChatIcons.value && !isRecentOnly.value && activeThreadId.value === undefined,
);
// Assistant agent threads show next to the Assistant threads wherever this list is not
// scoped by its host, with or without n8n Chat.
const includesAssistantAgentThreads = computed(
	() => instanceAiSettingsStore.isAssistantAgentEnabled && !isScoped.value,
);
// The recent-only list reads the store, so only the paged list pages through them.
const pagesAssistantAgentThreads = computed(
	() => includesAssistantAgentThreads.value && !isRecentOnly.value,
);
const usesMergedHistory = computed(
	() => searchesAgentThreads.value || pagesAssistantAgentThreads.value,
);

const {
	history,
	search,
	sentinelRef,
	items: mergedItems,
	hasMore: mergedHasMore,
	isLoading: mergedIsLoading,
	error: mergedError,
	loadMore,
} = useMergedChatHistory({
	enabled: () => searchesAgentThreads.value,
	assistantAgentEnabled: () => pagesAssistantAgentThreads.value,
});

const menuOpen = ref(false);
const menuContentId = useId();
const historyDropdownRef = ref<{
	highlightFirstItem: () => void;
	focusTrigger: () => void;
} | null>(null);
const editingThreadId = ref<string | null>(null);
const editingTitle = ref('');
const renameInput = ref<HTMLInputElement | null>(null);

const threadActions: Array<ActionDropdownItem<'rename' | 'delete'>> = [
	{
		id: 'rename',
		label: i18n.baseText('instanceAi.sidebar.renameThread'),
		icon: 'pencil',
	},
	{
		id: 'delete',
		label: i18n.baseText('instanceAi.sidebar.deleteThread'),
		icon: 'trash-2',
	},
];

const agentActions = agentThreadActions(i18n);

const RETRY_ITEM_ID = '__retry__';
const VIEW_ALL_ITEM_ID = '__view-all__';
const AGENT_ITEM_ID_PREFIX = 'agent:';
const ASSISTANT_AGENT_ITEM_ID_PREFIX = 'assistant-agent:';

function itemRowId(item: RecentChatItem): string {
	if (item.kind === 'assistant') return item.thread.id;
	const prefix = item.kind === 'agent' ? AGENT_ITEM_ID_PREFIX : ASSISTANT_AGENT_ITEM_ID_PREFIX;
	return `${prefix}${item.thread.id}`;
}

function isPrefixedRowId(itemId: string): boolean {
	return (
		itemId.startsWith(AGENT_ITEM_ID_PREFIX) || itemId.startsWith(ASSISTANT_AGENT_ITEM_ID_PREFIX)
	);
}

const scopedItems = computed<RecentChatItem[]>(() => {
	// Same merge as the sidebar.
	if (isRecentOnly.value) {
		return mergeRecentChats(history.value.threads, agentThreadsStore.knownThreads, {
			limit: RECENT_CHATS_LIMIT,
			openThreadId: activeThreadId.value,
			assistantAgentThreads: includesAssistantAgentThreads.value
				? assistantAgentThreadsStore.knownThreads
				: [],
		});
	}
	// Agent threads merged in by the server search, and Assistant agent threads —
	// `useMergedChatHistory` already folds the sources together, gated by the options above.
	if (usesMergedHistory.value) return mergedItems.value;
	// Scope the server-paged history to the embedding host's subject, such as one agent.
	const filter = props.filter;
	if (!filter) {
		return history.value.threads.map((thread) => ({ kind: 'assistant' as const, thread }));
	}
	// The host loads the Assistant agent threads of its subject into the store, so the
	// search runs here, while the server searches the Assistant history.
	const searchTerm = history.value.search.trim().toLowerCase();
	const agentThreads = instanceAiSettingsStore.isAssistantAgentEnabled
		? assistantAgentThreadsStore.knownThreads.filter(
				(thread) =>
					filter(thread) &&
					(thread.title ?? thread.firstMessage ?? '').toLowerCase().includes(searchTerm),
			)
		: [];
	return [
		...history.value.threads
			.filter(filter)
			.map((thread) => ({ kind: 'assistant' as const, thread })),
		...agentThreads.map((thread) => ({ kind: 'assistant-agent' as const, thread })),
	].sort((a, b) => Date.parse(b.thread.updatedAt) - Date.parse(a.thread.updatedAt));
});

// The recent-only list never pages; "View all" opens the full list.
const hasMore = computed(() => {
	if (isRecentOnly.value) return false;
	if (usesMergedHistory.value) return mergedHasMore.value;
	return history.value.hasMore;
});
const isLoading = computed(() =>
	usesMergedHistory.value ? mergedIsLoading.value : history.value.loading,
);
const error = computed(() => (usesMergedHistory.value ? mergedError.value : history.value.error));

const menuItems = computed<Array<DropdownMenuItemProps<string, ChatHistoryItemData>>>(() =>
	scopedItems.value.map((item) => {
		if (item.kind === 'assistant') {
			return {
				id: item.thread.id,
				label: item.thread.title,
				disabled: props.disabled,
				testId: 'instance-ai-thread-item',
				data: {
					updatedAt: item.thread.updatedAt ?? item.thread.createdAt,
					actions: threadActions,
				},
			};
		}
		return {
			id: itemRowId(item),
			label: chatItemTitle(item, i18n),
			disabled: props.disabled,
			testId:
				item.kind === 'agent'
					? 'instance-ai-agent-thread-item'
					: 'instance-ai-assistant-agent-thread-item',
			data: {
				updatedAt: item.thread.updatedAt,
				actions: item.kind === 'agent' ? agentActions : threadActions,
			},
		};
	}),
);

const trailingItems = computed<Array<DropdownMenuItemProps<string, ChatHistoryItemData>>>(() => {
	if (scopedItems.value.length === 0) return [];
	const items: Array<DropdownMenuItemProps<string, ChatHistoryItemData>> = [];
	if (error.value && !isLoading.value) {
		items.push({
			id: RETRY_ITEM_ID,
			label: i18n.baseText('generic.retry'),
			testId: 'instance-ai-thread-list-retry',
			keepOpen: true,
			divided: true,
		});
	}
	if (props.navigate) {
		items.push({
			id: VIEW_ALL_ITEM_ID,
			label: i18n.baseText('instanceAi.threads.viewAll'),
			icon: { type: 'icon', value: 'list' },
			testId: 'instance-ai-view-all-threads',
			divided: true,
		});
	}
	return items;
});

const itemsById = computed(
	() => new Map(scopedItems.value.map((item) => [itemRowId(item), item] as const)),
);

const lastVisibleItemId = computed(() => {
	const last = scopedItems.value.at(-1);
	return last ? itemRowId(last) : undefined;
});
let restoreTriggerFocus = false;

// Counts the shown rows, so a search that only matches agent threads also highlights.
watch(
	[() => scopedItems.value.length, () => history.value.search],
	([threadCount, searchTerm], [previousThreadCount]) => {
		if (!searchTerm || previousThreadCount !== 0 || threadCount === 0) return;
		void nextTick(() => historyDropdownRef.value?.highlightFirstItem());
	},
);

function handleMenuOpenChange(open: boolean) {
	menuOpen.value = open;
	if (open) {
		restoreTriggerFocus = false;
		// Same store and page size as the sidebar, so both lists agree.
		if (showChatIcons.value)
			void agentThreadsStore.fetchRecent(AGENT_N8N_CHAT_RECENT_THREADS_LIMIT);
		if (includesAssistantAgentThreads.value) void assistantAgentThreadsStore.fetchRecent();
		return;
	}
	if (!restoreTriggerFocus) return;

	restoreTriggerFocus = false;
	void nextTick(() => historyDropdownRef.value?.focusTrigger());
}

function closeMenu() {
	restoreTriggerFocus = true;
	handleMenuOpenChange(false);
}

useEventListener(
	document,
	'keydown',
	(event: KeyboardEvent) => {
		if (!menuOpen.value || !(event.target instanceof HTMLElement)) return;
		const menu = event.target.closest<HTMLElement>('[data-menu-content]');
		if (menu?.id !== menuContentId) return;

		if (event.target === renameInput.value && (event.key === 'Enter' || event.key === 'Escape')) {
			event.preventDefault();
			event.stopPropagation();
			const threadId = editingThreadId.value;
			if (event.key === 'Enter' && threadId) void confirmRename(threadId);
			else cancelRename();
			void nextTick(() => menu.querySelector<HTMLInputElement>('input[type="text"]')?.focus());
			return;
		}

		if (event.key === 'Escape') restoreTriggerFocus = true;
	},
	{ capture: true },
);

async function handleDeleteThread(threadId: string) {
	const wasActive = threadId === activeThreadId.value;
	const deleted = await store.deleteThread(threadId);
	if (!deleted) return;
	clearPendingThreadHandoff(threadId);

	if (!wasActive) return;
	if (!props.navigate) {
		// No thread route of our own to land on — let the host decide.
		emit('deleted', true);
		return;
	}
	if (store.threads.length > 0) {
		void router.push({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId: store.threads[0].id },
		});
	} else {
		void router.push({ name: INSTANCE_AI_VIEW });
	}
}

function openAllThreads() {
	closeMenu();
	emit('close');
	void router.push({ name: INSTANCE_AI_THREADS_VIEW });
}

function setRenameInput(element: unknown) {
	renameInput.value = element instanceof HTMLInputElement ? element : null;
}

/**
 * The current title of a row the user can rename, and how to rename it. n8n Chat agent
 * threads have no rename.
 */
function renameTarget(itemId: string) {
	if (!isPrefixedRowId(itemId)) {
		const thread = history.value.threads.find((t) => t.id === itemId);
		if (!thread) return undefined;
		return {
			title: thread.title,
			rename: async (title: string) => await store.renameThread(itemId, title),
		};
	}
	const item = itemsById.value.get(itemId);
	if (item?.kind !== 'assistant-agent') return undefined;
	return {
		title: item.thread.title ?? '',
		rename: async (title: string) =>
			await assistantAgentThreadsStore.renameThread(item.thread.id, title),
	};
}

function startRename(itemId: string) {
	if (props.disabled) return;
	const target = renameTarget(itemId);
	if (!target) return;
	editingThreadId.value = itemId;
	editingTitle.value = target.title;
	void nextTick(() => {
		renameInput.value?.focus();
		renameInput.value?.select();
	});
}

async function confirmRename(itemId: string) {
	// Enter and the blur it causes both call this; leaving edit mode first keeps one request.
	if (editingThreadId.value !== itemId) return;
	editingThreadId.value = null;
	const title = editingTitle.value.trim();
	const target = renameTarget(itemId);
	if (!title || !target || title === target.title) return;
	try {
		await target.rename(title);
		toast.showMessage({
			type: 'success',
			title: i18n.baseText('instanceAi.threads.renameSuccess'),
		});
	} catch (renameError) {
		toast.showError(renameError, i18n.baseText('instanceAi.threads.renameError'));
	}
}

function cancelRename() {
	editingThreadId.value = null;
}

function handleThreadSelect(threadId: string) {
	if (props.disabled) return;
	restoreTriggerFocus = true;
	emit('select', threadId);
	if (props.navigate) {
		void router.push({ name: INSTANCE_AI_THREAD_VIEW, params: { threadId } });
	}
}

function handleMenuSelect(itemId: string) {
	if (itemId === RETRY_ITEM_ID) {
		loadMore();
		return;
	}
	if (itemId === VIEW_ALL_ITEM_ID) {
		openAllThreads();
		return;
	}
	if (props.disabled) return;
	if (!isPrefixedRowId(itemId)) {
		handleThreadSelect(itemId);
		return;
	}
	const item = itemsById.value.get(itemId);
	if (!item || item.kind === 'assistant') return;
	restoreTriggerFocus = true;
	// An embedding host opens its Assistant agent threads in place.
	if (item.kind === 'assistant-agent' && !props.navigate) {
		emit('select', item.thread.id);
		return;
	}
	void router.push(chatItemRoute(item));
}

async function handleDeleteAssistantAgentThread(thread: SystemAgentThreadSummary) {
	const deleted = await assistantAgentThreadsStore.deleteThread(thread);
	// Read the open thread after the request: the user can open another one meanwhile.
	if (!deleted || thread.id !== activeThreadId.value) return;
	if (props.navigate) {
		void router.push({ name: INSTANCE_AI_VIEW });
	} else {
		emit('deleted', true);
	}
}

function handleThreadAction(action: string, itemId: string) {
	if (props.disabled) return;
	if (action === 'rename') {
		// Wait for the action menu to unmount before the rename input takes focus.
		requestAnimationFrame(() => startRename(itemId));
		return;
	}
	if (action !== 'delete') return;
	if (isPrefixedRowId(itemId)) {
		const item = itemsById.value.get(itemId);
		// This dropdown is Assistant-only (never open on an agent's own chat page), so
		// deleting an agent thread here never needs to navigate away.
		if (item?.kind === 'agent') void agentThreadsStore.deleteThread(item.thread);
		if (item?.kind === 'assistant-agent') void handleDeleteAssistantAgentThread(item.thread);
		return;
	}
	void handleDeleteThread(itemId);
}
</script>

<template>
	<ChatHistoryDropdown
		ref="historyDropdownRef"
		:model-value="menuOpen"
		:items="menuItems"
		:trailing-items="trailingItems"
		:loading="isLoading && scopedItems.length === 0"
		:max-height="props.maxHeight"
		:search-placeholder="i18n.baseText('instanceAi.threads.searchPlaceholder')"
		:action-button-label="i18n.baseText('instanceAi.threads.actions')"
		:editing-item-id="editingThreadId ?? undefined"
		:actions-disabled="disabled"
		item-double-click-enabled
		:content-id="menuContentId"
		content-test-id="instance-ai-thread-list"
		@search="search = $event"
		@select="handleMenuSelect"
		@action="handleThreadAction"
		@item-dblclick="startRename"
		@update:model-value="handleMenuOpenChange"
	>
		<template v-if="$slots.trigger" #trigger>
			<slot name="trigger" />
		</template>

		<template v-if="showLeadingIcons" #item-leading="{ item, ui }">
			<RecentChatIcon
				v-if="itemsById.has(item.id)"
				:class="ui.class"
				:item="itemsById.get(item.id)"
			/>
			<N8nIcon
				v-else-if="item.icon?.type === 'icon'"
				:class="ui.class"
				:icon="item.icon.value"
				color="text-light"
				size="large"
			/>
		</template>

		<template #loading>
			<div :class="$style.status" role="status">
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('instanceAi.threads.loading') }}
				</N8nText>
			</div>
		</template>

		<template #empty>
			<div
				:class="$style.empty"
				:role="error ? 'alert' : 'status'"
				data-test-id="instance-ai-thread-list-empty"
			>
				<template v-if="error">
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('instanceAi.threads.loadError') }}
					</N8nText>
					<N8nButton variant="ghost" size="xsmall" @click="loadMore">
						{{ i18n.baseText('generic.retry') }}
					</N8nButton>
				</template>
				<div
					v-else-if="hasMore && !isLoading && !error"
					ref="sentinelRef"
					:class="$style.sentinel"
					data-test-id="instance-ai-thread-sentinel"
				/>
				<N8nText v-else size="small" color="text-light">
					{{
						i18n.baseText(
							history.search
								? 'instanceAi.threads.noSearchResults'
								: 'instanceAi.sidebar.noThreads',
						)
					}}
				</N8nText>
			</div>
		</template>

		<template #item-edit="{ item, ui }">
			<div :class="[$style.renameContainer, ui.class]">
				<input
					:ref="setRenameInput"
					v-model="editingTitle"
					:class="$style.renameInput"
					type="text"
					maxlength="255"
					:aria-label="i18n.baseText('instanceAi.threads.rename')"
					@blur="confirmRename(item.id)"
				/>
			</div>
		</template>

		<template #item-trailing="{ item }">
			<div
				v-if="item.id === lastVisibleItemId && hasMore && !isLoading && !error"
				ref="sentinelRef"
				:class="$style.sentinel"
				data-test-id="instance-ai-thread-sentinel"
			/>
		</template>

		<template v-if="scopedItems.length > 0 && (isLoading || error)" #footer>
			<div :class="$style.footer">
				<div v-if="isLoading" :class="$style.status" role="status">
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('instanceAi.threads.loading') }}
					</N8nText>
				</div>
				<div v-else :class="$style.status" role="alert">
					<N8nText size="small" color="text-light">
						{{ i18n.baseText('instanceAi.threads.loadError') }}
					</N8nText>
				</div>
			</div>
		</template>
	</ChatHistoryDropdown>
</template>

<style lang="scss" module>
.renameContainer {
	flex: 1;
}

.renameInput {
	width: 100%;
	padding: var(--spacing--4xs) var(--spacing--3xs);
	font-family: var(--font-family);
	font-size: var(--font-size--sm);
	line-height: var(--line-height--xl);
	color: var(--text-color);
	background: var(--background--surface);
	border: var(--border);
	border-color: var(--border-color--strong);
	border-radius: var(--radius);
	outline: none;
}

.status,
.empty {
	display: flex;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--xs);
}

.empty {
	flex-direction: column;
	text-align: center;
}

.sentinel {
	height: var(--spacing--5xs);
}

.footer {
	display: flex;
	align-items: center;
	justify-content: flex-start;
	border-top: var(--border);
	padding: var(--spacing--4xs);
}

.footer .status {
	flex: 1;
}
</style>
