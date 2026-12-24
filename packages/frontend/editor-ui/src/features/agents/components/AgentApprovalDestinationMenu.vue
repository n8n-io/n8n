<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import {
	N8nButton,
	N8nDropdownMenu,
	N8nDropdownMenuItem,
	N8nIcon,
	type DropdownMenuItemProps,
	type DropdownMenuPlacement,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useToast } from '@n8n/composables/useToast';
import {
	AGENT_DECISION_TRIGGER_NODE_TYPE,
	type AgentHitlChannelDescriptor,
	type AgentHitlOption,
} from '@n8n/api-types';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import {
	getAgentHitlChannels,
	getAgentHitlChannelOptions,
} from '@/features/agents/composables/useAgentApi';
import { useCreateApprovalWorkflow } from '@/features/agents/composables/useCreateApprovalWorkflow';
import {
	approvalName,
	type ApprovalDestination,
} from '@/features/agents/utils/approvalDestination';
import type { AgentHitlContext } from './agent-hitl.types';

const props = withDefaults(
	defineProps<{
		context: AgentHitlContext;
		projectId: string;
		disabled?: boolean;
		existing?: boolean;
		excludeIds?: string[];
		iconOnly?: boolean;
		/** Aligns the empty-state add button with other AgentChipRow buttons. */
		chipRow?: boolean;
		teleported?: boolean;
		/** Offer workflow destinations only; a guardrail review cannot route to a channel. */
		workflowOnly?: boolean;
		placement?: DropdownMenuPlacement;
		label: string;
		testId?: string;
	}>(),
	{
		placement: 'bottom-start',
	},
);

const emit = defineEmits<{
	select: [destination: ApprovalDestination];
	attach: [id: string];
}>();

defineSlots<{ trigger?: () => unknown }>();

const i18n = useI18n();
const toast = useToast();
const api = useRootStore().restApiContext;
const workflows = useWorkflowsListStore();
const createWorkflow = useCreateApprovalWorkflow();

const PAGE_SIZE = 20;
/** Long recipient lists (for example a Slack workspace) scroll in the sub-menu. */
const SUB_MENU_MAX_HEIGHT = 'calc(var(--spacing--5xl) * 1.25)';
const WORKFLOW_SOURCE_ID = 'source:workflow';
const searchDebounceMs = getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH);

type DestinationSource = 'workflow' | AgentHitlChannelDescriptor;

interface DestinationPage {
	source: DestinationSource;
	guildId?: string;
	agentId?: string;
	query: string;
	options: AgentHitlOption[];
	cursor?: string;
	hasMore: boolean;
	loading: boolean;
	failed: boolean;
	target: number;
}

type ItemAction =
	| { kind: 'attach'; id: string }
	| { kind: 'select'; destination: ApprovalDestination }
	| { kind: 'guild'; channelKey: string; guild: AgentHitlOption }
	| { kind: 'guild-back'; channelKey: string }
	| { kind: 'load-more'; pageKeys: string[] }
	| { kind: 'retry'; pageKeys: string[] };

const open = ref(false);
const busy = ref(false);
const searchQuery = ref('');
const channels = ref<AgentHitlChannelDescriptor[]>([]);
const channelsLoading = ref(false);
const selectedGuilds = reactive<Record<string, AgentHitlOption | undefined>>({});
const pages = reactive<Record<string, DestinationPage>>({});
const inFlightRequests = new Map<string, Promise<void>>();

let menuSession = 0;

const agentId = computed(() => props.context.agentId);

const existingApprovers = computed(() =>
	(props.context.getConfig()?.hitlConfigurations ?? []).filter(
		({ id, method }) =>
			!props.excludeIds?.includes(id) && (!props.workflowOnly || method === 'workflow'),
	),
);

function channelKey(channel: AgentHitlChannelDescriptor): string {
	return `${channel.channel}:${channel.credentialId}`;
}

function channelSourceId(channel: AgentHitlChannelDescriptor): string {
	return `source:channel:${channelKey(channel)}`;
}

function hasGuildField(channel: AgentHitlChannelDescriptor): boolean {
	return channel.fields.some((field) => field.name === 'guild');
}

function isTextChannel(channel: AgentHitlChannelDescriptor): boolean {
	return channel.fields.some((field) => field.type === 'text');
}

function getPageKey(source: DestinationSource, guildId: string | undefined, query: string): string {
	const sourceKey = source === 'workflow' ? source : channelKey(source);
	return JSON.stringify([sourceKey, guildId ?? '', query]);
}

function getOrCreatePage(
	source: DestinationSource,
	guildId: string | undefined,
	query: string,
): { key: string; entry: DestinationPage } {
	const trimmed = query.trim().slice(0, 200);
	const key = getPageKey(source, guildId, trimmed);
	let entry = pages[key];
	if (!entry) {
		pages[key] = {
			source,
			guildId,
			agentId: agentId.value,
			query: trimmed,
			options: [],
			hasMore: true,
			loading: false,
			failed: false,
			target: PAGE_SIZE,
		};
		entry = pages[key];
	}
	return { key, entry };
}

function resetState() {
	menuSession++;
	searchQuery.value = '';
	channels.value = [];
	channelsLoading.value = false;
	inFlightRequests.clear();
	for (const key of Object.keys(pages)) {
		delete pages[key];
	}
	for (const key of Object.keys(selectedGuilds)) {
		delete selectedGuilds[key];
	}
}

onBeforeUnmount(() => {
	menuSession++;
});

watch([open, agentId, () => props.projectId], async ([isOpen, id, projectId], _, onCleanup) => {
	resetState();
	let active = true;
	onCleanup(() => {
		active = false;
	});
	if (!isOpen || !id || props.workflowOnly) return;
	channelsLoading.value = true;
	try {
		const result = await getAgentHitlChannels(api, projectId, id);
		if (active) {
			channels.value = result;
			if (searchQuery.value.trim()) {
				void runRootSearch(searchQuery.value);
			}
		}
	} catch (error) {
		if (active) toast.showError(error, i18n.baseText('agents.hitl.loadFailed'));
	} finally {
		if (active) channelsLoading.value = false;
	}
});

async function fetchPage(entry: DestinationPage) {
	if (!open.value || !entry.hasMore) return;
	const selected = entry.source;
	const session = menuSession;
	const projectId = props.projectId;
	entry.loading = true;
	entry.failed = false;
	try {
		while (open.value && entry.hasMore && entry.options.length < entry.target) {
			if (selected === 'workflow') {
				const rows = await workflows.searchWorkflows({
					projectId,
					query: entry.query,
					triggerNodeTypes: [AGENT_DECISION_TRIGGER_NODE_TYPE],
					isArchived: false,
					select: ['id', 'name'],
					options: {
						take: PAGE_SIZE,
						skip: entry.options.length,
						sortBy: 'name:asc',
						includeScopes: false,
					},
				});
				entry.options.push(...rows.map(({ id, name }) => ({ id, name })));
				entry.hasMore = rows.length === PAGE_SIZE;
			} else if (entry.agentId) {
				const field = !entry.guildId && hasGuildField(selected) ? 'guild' : 'recipient';
				const result = await getAgentHitlChannelOptions(api, projectId, entry.agentId, {
					channel: selected.channel,
					credentialId: selected.credentialId,
					field,
					query: entry.query,
					cursor: entry.cursor,
					guildId: entry.guildId,
				});
				entry.options.push(
					...result.options.filter(
						(row) =>
							!entry.options.some((option) => row.id === option.id && row.kind === option.kind),
					),
				);
				entry.hasMore = !!result.nextCursor && result.nextCursor !== entry.cursor;
				entry.cursor = result.nextCursor;
			} else {
				entry.hasMore = false;
			}
			// Stop fetching a cached page if this menu session has ended.
			if (session !== menuSession) return;
		}
	} catch {
		entry.failed = true;
	} finally {
		entry.loading = false;
	}
}

function loadPage(entry: DestinationPage): Promise<void> {
	const key = getPageKey(entry.source, entry.guildId, entry.query);
	const existing = inFlightRequests.get(key);
	if (existing) return existing;
	if (!open.value || !entry.hasMore) return Promise.resolve();
	const promise = fetchPage(entry).finally(() => {
		if (inFlightRequests.get(key) === promise) {
			inFlightRequests.delete(key);
		}
	});
	inFlightRequests.set(key, promise);
	return promise;
}

type RegisterAction = (id: string, action: ItemAction) => string;

function buildWorkflowDestination(row: AgentHitlOption): ApprovalDestination {
	return { method: 'workflow', workflowId: row.id, name: row.name };
}

function buildChannelDestination(
	channel: AgentHitlChannelDescriptor,
	row: AgentHitlOption,
	guildId?: string,
): ApprovalDestination | undefined {
	if (!row.kind) return undefined;
	return {
		method: 'channel',
		channel: channel.channel,
		credentialId: channel.credentialId,
		guildId,
		recipient: { id: row.id, kind: row.kind, name: row.name },
		name: row.name,
	};
}

function buildPageChildren(
	source: DestinationSource,
	guildId: string | undefined,
	pageKey: string,
	entry: DestinationPage,
	registerAction: RegisterAction,
): Array<DropdownMenuItemProps<string>> {
	const children: Array<DropdownMenuItemProps<string>> = [];
	const visible = entry.options.slice(0, entry.target);

	if (typeof source === 'object' && guildId) {
		const cKey = channelKey(source);
		const guildPage = pages[getPageKey(source, undefined, '')];
		if ((guildPage?.options.length ?? 0) > 1) {
			const guildName = selectedGuilds[cKey]?.name ?? i18n.baseText('agents.hitl.server');
			children.push({
				id: registerAction(`guild-back:${cKey}`, { kind: 'guild-back', channelKey: cKey }),
				label: guildName,
				icon: { type: 'icon', value: 'arrow-left' },
				keepOpen: true,
			});
		}
	}

	if (source === 'workflow') {
		for (const row of visible) {
			children.push({
				id: registerAction(`wf:${row.id}`, {
					kind: 'select',
					destination: buildWorkflowDestination(row),
				}),
				label: row.name,
			});
		}
	} else if (hasGuildField(source) && !guildId) {
		const cKey = channelKey(source);
		if (visible.length > 0) {
			children.push({
				id: `header:guild:${cKey}`,
				label: i18n.baseText('agents.hitl.server'),
				header: true,
			});
			for (const row of visible) {
				children.push({
					id: registerAction(`guild:${cKey}:${row.id}`, {
						kind: 'guild',
						channelKey: cKey,
						guild: row,
					}),
					label: row.name,
					keepOpen: true,
				});
			}
		}
	} else {
		const cKey = channelKey(source);
		const users = visible.filter((row) => row.kind === 'user');
		const channelRows = visible.filter((row) => row.kind === 'channel');
		const showDiscordHint =
			source.channel === 'discord' && !entry.loading && !entry.failed && users.length === 0;

		if (users.length > 0 || showDiscordHint) {
			children.push({
				id: `header:people:${cKey}`,
				label: i18n.baseText('agents.hitl.people'),
				header: true,
				divided: children.length > 0,
			});
			if (showDiscordHint) {
				children.push({
					id: `hint:discord-people:${cKey}`,
					label: i18n.baseText('agents.hitl.discordPeopleSearchHint'),
					disabled: true,
				});
			}
			for (const row of users) {
				const destination = buildChannelDestination(source, row, guildId);
				if (!destination) continue;
				children.push({
					id: registerAction(`recipient:${cKey}:${guildId ?? ''}:user:${row.id}`, {
						kind: 'select',
						destination,
					}),
					label: row.name,
				});
			}
		}

		if (channelRows.length > 0) {
			children.push({
				id: `header:channels:${cKey}`,
				label: i18n.baseText('agents.hitl.channels'),
				header: true,
				divided: children.length > 0,
			});
			for (const row of channelRows) {
				const destination = buildChannelDestination(source, row, guildId);
				if (!destination) continue;
				children.push({
					id: registerAction(`recipient:${cKey}:${guildId ?? ''}:channel:${row.id}`, {
						kind: 'select',
						destination,
					}),
					label: row.name,
				});
			}
		}
	}

	if (entry.failed) {
		children.push({
			id: `failed:${pageKey}`,
			label: i18n.baseText('agents.hitl.destinationLoadFailed'),
			disabled: true,
			divided: children.length > 0,
		});
		children.push({
			id: registerAction(`retry:${pageKey}`, { kind: 'retry', pageKeys: [pageKey] }),
			label: i18n.baseText('agents.hitl.retry'),
			keepOpen: true,
		});
	} else if (!entry.loading && visible.length === 0 && children.length === 0) {
		children.push({
			id: `empty:${pageKey}`,
			label: i18n.baseText('agents.hitl.noDestinations'),
			disabled: true,
		});
	} else if (entry.hasMore || entry.options.length > entry.target) {
		children.push({
			id: registerAction(`more:${pageKey}`, { kind: 'load-more', pageKeys: [pageKey] }),
			label: i18n.baseText('agents.hitl.loadMore'),
			keepOpen: true,
			divided: true,
			disabled: entry.loading,
		});
	}

	return children;
}

const trimmedSearch = computed(() => searchQuery.value.trim().slice(0, 200));

function buildBrowseItems(registerAction: RegisterAction): Array<DropdownMenuItemProps<string>> {
	const items: Array<DropdownMenuItemProps<string>> = [];

	if (props.existing && existingApprovers.value.length > 0) {
		for (const configuration of existingApprovers.value) {
			items.push({
				id: registerAction(`attach:${configuration.id}`, {
					kind: 'attach',
					id: configuration.id,
				}),
				label: approvalName(configuration),
				icon: {
					type: 'icon',
					value: configuration.method === 'workflow' ? 'workflow' : configuration.channel,
				},
			});
		}
	}

	const workflowPageKey = getPageKey('workflow', undefined, '');
	const workflowPage = pages[workflowPageKey];
	const workflowLoading =
		!workflowPage || (workflowPage.loading && workflowPage.options.length === 0);

	items.push({
		id: WORKFLOW_SOURCE_ID,
		label: i18n.baseText('agents.hitl.workflowMethod'),
		icon: { type: 'icon', value: 'workflow' },
		divided: items.length > 0,
		disabled: busy.value,
		loading: workflowLoading,
		children: workflowPage
			? buildPageChildren('workflow', undefined, workflowPageKey, workflowPage, registerAction)
			: [],
	});

	if (!props.workflowOnly) {
		for (const channel of channels.value) {
			const cKey = channelKey(channel);
			if (isTextChannel(channel)) {
				items.push({
					id: channelSourceId(channel),
					label: channel.label,
					icon: { type: 'icon', value: channel.channel },
					disabled: busy.value,
					children: [
						{
							id: `hint:text:${cKey}`,
							label: i18n.baseText('agents.hitl.telegramUserId'),
							disabled: true,
						},
					],
				});
				continue;
			}

			const guildId = hasGuildField(channel) ? selectedGuilds[cKey]?.id : undefined;
			const pageKey = getPageKey(channel, guildId, '');
			const entry = pages[pageKey];
			const isLoading = !entry || (entry.loading && entry.options.length === 0);

			items.push({
				id: channelSourceId(channel),
				label: channel.label,
				icon: { type: 'icon', value: channel.channel },
				disabled: busy.value,
				loading: isLoading,
				children: entry ? buildPageChildren(channel, guildId, pageKey, entry, registerAction) : [],
			});
		}
	}

	return items;
}

function getSearchChannelGuildIds(channel: AgentHitlChannelDescriptor): string[] {
	const cKey = channelKey(channel);
	const selected = selectedGuilds[cKey];
	if (selected) return [selected.id];
	const guildPage = pages[getPageKey(channel, undefined, '')];
	return (guildPage?.options ?? []).map((guild) => guild.id);
}

function buildSearchItems(registerAction: RegisterAction): Array<DropdownMenuItemProps<string>> {
	const query = trimmedSearch.value;
	const lowerQuery = query.toLowerCase();
	const items: Array<DropdownMenuItemProps<string>> = [];

	if (props.existing && existingApprovers.value.length > 0) {
		const matchingExisting = existingApprovers.value.filter((cfg) =>
			approvalName(cfg).toLowerCase().includes(lowerQuery),
		);
		for (const configuration of matchingExisting) {
			items.push({
				id: registerAction(`attach:${configuration.id}`, {
					kind: 'attach',
					id: configuration.id,
				}),
				label: approvalName(configuration),
				icon: {
					type: 'icon',
					value: configuration.method === 'workflow' ? 'workflow' : configuration.channel,
				},
			});
		}
	}

	const workflowPageKey = getPageKey('workflow', undefined, query);
	const workflowPage = pages[workflowPageKey];
	if (workflowPage && (workflowPage.options.length > 0 || workflowPage.failed)) {
		items.push({
			id: 'search-header:workflows',
			label: i18n.baseText('agents.hitl.workflows'),
			header: true,
			divided: items.length > 0,
		});
		for (const row of workflowPage.options.slice(0, workflowPage.target)) {
			items.push({
				id: registerAction(`search:wf:${row.id}`, {
					kind: 'select',
					destination: buildWorkflowDestination(row),
				}),
				label: row.name,
				icon: { type: 'icon', value: 'workflow' },
			});
		}
		if (workflowPage.failed) {
			items.push({
				id: `search-failed:${workflowPageKey}`,
				label: i18n.baseText('agents.hitl.destinationLoadFailed'),
				disabled: true,
			});
			items.push({
				id: registerAction(`search-retry:${workflowPageKey}`, {
					kind: 'retry',
					pageKeys: [workflowPageKey],
				}),
				label: i18n.baseText('agents.hitl.retry'),
				keepOpen: true,
			});
		} else if (workflowPage.hasMore || workflowPage.options.length > workflowPage.target) {
			items.push({
				id: registerAction(`search-more:${workflowPageKey}`, {
					kind: 'load-more',
					pageKeys: [workflowPageKey],
				}),
				label: i18n.baseText('agents.hitl.loadMore'),
				keepOpen: true,
				disabled: workflowPage.loading,
			});
		}
	}

	if (!props.workflowOnly) {
		for (const channel of channels.value) {
			const cKey = channelKey(channel);
			if (isTextChannel(channel)) {
				if (/^\d+$/.test(query)) {
					const destination = buildChannelDestination(channel, {
						id: query,
						name: query,
						kind: 'user',
					});
					if (destination) {
						items.push({
							id: `search-header:${cKey}`,
							label: channel.label,
							header: true,
							divided: items.length > 0,
						});
						items.push({
							id: registerAction(`search:text:${cKey}:${query}`, {
								kind: 'select',
								destination,
							}),
							label: `${i18n.baseText('agents.hitl.useTelegramId')}: ${query}`,
							icon: { type: 'icon', value: channel.channel },
						});
					}
				}
				continue;
			}

			if (hasGuildField(channel) && !selectedGuilds[cKey]) {
				const guildPageKey = getPageKey(channel, undefined, '');
				const guildPage = pages[guildPageKey];
				if (guildPage?.failed) {
					items.push({
						id: `search-header:${cKey}`,
						label: channel.label,
						header: true,
						divided: items.length > 0,
					});
					items.push({
						id: `search-failed:${guildPageKey}`,
						label: i18n.baseText('agents.hitl.destinationLoadFailed'),
						disabled: true,
					});
					items.push({
						id: registerAction(`search-retry:${guildPageKey}`, {
							kind: 'retry',
							pageKeys: [guildPageKey],
						}),
						label: i18n.baseText('agents.hitl.retry'),
						keepOpen: true,
					});
					continue;
				}
			}

			const guildIds = hasGuildField(channel) ? getSearchChannelGuildIds(channel) : [undefined];
			const channelMatches: Array<{ row: AgentHitlOption; guildId?: string }> = [];
			const failedPageKeys: string[] = [];
			const loadMorePages: Array<{ pageKey: string; loading: boolean }> = [];
			for (const guildId of guildIds) {
				const pageKey = getPageKey(channel, guildId, query);
				const entry = pages[pageKey];
				if (!entry) continue;
				for (const row of entry.options.slice(0, entry.target)) {
					if (!row.kind) continue;
					channelMatches.push({ row, guildId });
				}
				if (entry.failed) {
					failedPageKeys.push(pageKey);
				} else if (entry.hasMore || entry.options.length > entry.target) {
					loadMorePages.push({ pageKey, loading: entry.loading });
				}
			}

			if (channelMatches.length > 0 || failedPageKeys.length > 0) {
				items.push({
					id: `search-header:${cKey}`,
					label: channel.label,
					header: true,
					divided: items.length > 0,
				});
				for (const { row, guildId } of channelMatches) {
					const destination = buildChannelDestination(channel, row, guildId);
					if (!destination) continue;
					items.push({
						id: registerAction(`search:recipient:${cKey}:${guildId ?? ''}:${row.kind}:${row.id}`, {
							kind: 'select',
							destination,
						}),
						label: row.name,
						icon: { type: 'icon', value: channel.channel },
					});
				}
				if (failedPageKeys.length > 0) {
					items.push({
						id: `search-failed:${cKey}`,
						label: i18n.baseText('agents.hitl.destinationLoadFailed'),
						disabled: true,
					});
					items.push({
						id: registerAction(`search-retry:${cKey}`, {
							kind: 'retry',
							pageKeys: failedPageKeys,
						}),
						label: i18n.baseText('agents.hitl.retry'),
						keepOpen: true,
					});
				} else if (loadMorePages.length > 0) {
					items.push({
						id: registerAction(`search-more:${cKey}`, {
							kind: 'load-more',
							pageKeys: loadMorePages.map((item) => item.pageKey),
						}),
						label: i18n.baseText('agents.hitl.loadMore'),
						keepOpen: true,
						disabled: loadMorePages.every((item) => item.loading),
					});
				}
			}
		}
	}

	return items;
}

const isSearchLoading = computed(() => {
	const query = trimmedSearch.value;
	if (!query) return false;
	if (channelsLoading.value) return true;
	const wfPage = pages[getPageKey('workflow', undefined, query)];
	if (wfPage?.loading) return true;
	if (!props.workflowOnly) {
		for (const channel of channels.value) {
			if (isTextChannel(channel)) continue;
			if (hasGuildField(channel)) {
				const guildPage = pages[getPageKey(channel, undefined, '')];
				if (guildPage?.loading) return true;
				for (const guildId of getSearchChannelGuildIds(channel)) {
					if (pages[getPageKey(channel, guildId, query)]?.loading) return true;
				}
			} else if (pages[getPageKey(channel, undefined, query)]?.loading) {
				return true;
			}
		}
	}
	return false;
});

const menuState = computed(() => {
	const actionMap = new Map<string, ItemAction>();
	const register: RegisterAction = (id, action) => {
		actionMap.set(id, action);
		return id;
	};
	const items = trimmedSearch.value ? buildSearchItems(register) : buildBrowseItems(register);
	return { items, actionMap };
});

const menuItems = computed(() => menuState.value.items);

const rootLoading = computed(() =>
	trimmedSearch.value ? isSearchLoading.value && menuItems.value.length === 0 : false,
);

async function runRootSearch(term: string) {
	const query = term.trim().slice(0, 200);
	if (!query || !open.value) return;

	const session = menuSession;
	const fetches: Array<Promise<void>> = [];

	const { entry: wfEntry } = getOrCreatePage('workflow', undefined, query);
	fetches.push(loadPage(wfEntry));

	if (!props.workflowOnly) {
		for (const channel of channels.value) {
			if (isTextChannel(channel)) continue;
			if (hasGuildField(channel)) {
				const cKey = channelKey(channel);
				const selected = selectedGuilds[cKey];
				if (selected) {
					const { entry } = getOrCreatePage(channel, selected.id, query);
					fetches.push(loadPage(entry));
				} else {
					fetches.push(
						(async () => {
							const { entry: guildEntry } = getOrCreatePage(channel, undefined, '');
							await loadPage(guildEntry);
							if (session !== menuSession || !open.value) return;
							await Promise.all(
								guildEntry.options.slice(0, 5).map((guild) => {
									const { entry } = getOrCreatePage(channel, guild.id, query);
									return loadPage(entry);
								}),
							);
						})(),
					);
				}
			} else {
				const { entry } = getOrCreatePage(channel, undefined, query);
				fetches.push(loadPage(entry));
			}
		}
	}

	await Promise.all(fetches);
}

function onSearch(term: string) {
	searchQuery.value = term;
	if (term.trim()) {
		void runRootSearch(term);
	}
}

function onSubmenuToggle(itemId: string, isOpen: boolean) {
	if (!isOpen || !open.value) return;
	if (itemId === WORKFLOW_SOURCE_ID) {
		const { entry } = getOrCreatePage('workflow', undefined, '');
		void loadPage(entry);
		return;
	}
	const channel = channels.value.find((ch) => channelSourceId(ch) === itemId);
	if (!channel || isTextChannel(channel)) return;
	const guildId = hasGuildField(channel) ? selectedGuilds[channelKey(channel)]?.id : undefined;
	const { entry } = getOrCreatePage(channel, guildId, '');
	void loadPage(entry);
}

function onSelect(itemId: string) {
	if (busy.value || props.disabled) return;
	const action = menuState.value.actionMap.get(itemId);
	if (!action) return;

	switch (action.kind) {
		case 'attach':
			emit('attach', action.id);
			break;
		case 'select':
			emit('select', action.destination);
			break;
		case 'guild': {
			selectedGuilds[action.channelKey] = action.guild;
			const channel = channels.value.find((ch) => channelKey(ch) === action.channelKey);
			if (channel) {
				const { entry } = getOrCreatePage(channel, action.guild.id, '');
				void loadPage(entry);
			}
			break;
		}
		case 'guild-back':
			delete selectedGuilds[action.channelKey];
			break;
		case 'load-more': {
			for (const pageKey of action.pageKeys) {
				const entry = pages[pageKey];
				if (entry && !entry.loading) {
					entry.target += PAGE_SIZE;
					void loadPage(entry);
				}
			}
			break;
		}
		case 'retry': {
			for (const pageKey of action.pageKeys) {
				const entry = pages[pageKey];
				if (!entry) continue;
				entry.failed = false;
				const retryPromise = loadPage(entry);
				if (
					typeof entry.source === 'object' &&
					hasGuildField(entry.source) &&
					!entry.guildId &&
					trimmedSearch.value
				) {
					void retryPromise.then(() => {
						if (open.value && trimmedSearch.value) {
							void runRootSearch(trimmedSearch.value);
						}
					});
				}
			}
			break;
		}
	}
}

async function create() {
	if (busy.value || props.disabled) return;
	busy.value = true;
	const session = menuSession;
	const isCurrent = () => open.value && menuSession === session && !props.disabled;
	try {
		const workflow = await createWorkflow(props.projectId, props.context.getConfig()?.name);
		if (!isCurrent()) return;
		emit('select', { method: 'workflow', workflowId: workflow.id, name: workflow.name });
		open.value = false;
	} catch (error) {
		if (isCurrent()) toast.showError(error, i18n.baseText('agents.hitl.createFailed'));
	} finally {
		busy.value = false;
	}
}
</script>

<template>
	<N8nDropdownMenu
		v-model="open"
		:items="menuItems"
		:loading="rootLoading"
		:disabled="disabled || busy"
		:teleported="teleported ?? false"
		:placement="placement"
		:sub-menu-max-height="SUB_MENU_MAX_HEIGHT"
		searchable
		:search-placeholder="i18n.baseText('agents.hitl.searchDestinations')"
		:search-debounce="searchDebounceMs"
		:empty-text="i18n.baseText('agents.hitl.noDestinations')"
		@search="onSearch"
		@submenu:toggle="onSubmenuToggle"
		@select="onSelect"
	>
		<template #trigger>
			<slot name="trigger">
				<N8nButton
					variant="ghost"
					size="medium"
					:icon-only="iconOnly"
					:disabled="disabled || busy"
					:loading="busy"
					:aria-label="label"
					:class="{
						[$style.emptyAddButton]: !iconOnly,
						[$style.chipRowEmpty]: !iconOnly && chipRow,
					}"
					:data-testid="testId"
				>
					<template #icon>
						<N8nIcon icon="plus" :size="16" :color="iconOnly ? 'text-light' : undefined" />
					</template>
					<template v-if="!iconOnly">{{ label }}</template>
				</N8nButton>
			</slot>
		</template>
		<template v-if="!trimmedSearch" #footer>
			<N8nDropdownMenuItem
				id="create-workflow"
				:label="i18n.baseText('agents.hitl.createWorkflow')"
				:icon="{ type: 'icon', value: 'plus' }"
				:disabled="busy || disabled"
				:close-on-select="false"
				test-id="approval-create-workflow"
				@select="create"
			/>
		</template>
	</N8nDropdownMenu>
</template>

<style module lang="scss">
.emptyAddButton {
	--button--color: var(--text-color--subtler);

	&:hover {
		--button--color: var(--text-color);
		background-color: transparent;
	}
}

.chipRowEmpty {
	margin-inline-start: calc(-1 * var(--spacing--xs));
	margin-top: calc(-1 * var(--spacing--4xs));
}
</style>
