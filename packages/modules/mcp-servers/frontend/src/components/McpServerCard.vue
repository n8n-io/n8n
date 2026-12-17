<script setup lang="ts">
import type { McpServerListItem } from '@n8n/api-types';
import {
	N8nActionDropdown,
	N8nBadge,
	N8nCard,
	N8nText,
	type ActionDropdownItem,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { RouterLink, type RouteLocationRaw } from 'vue-router';

import McpServerItemsPill from './McpServerItemsPill.vue';

// The card shows no project label and no icon. Builders cannot choose an icon yet.
const props = defineProps<{
	server: McpServerListItem;
	to: RouteLocationRaw;
}>();

const emit = defineEmits<{
	open: [];
	copyShareLink: [];
	copyUrl: [];
}>();

const i18n = useI18n();

type CardAction = 'open' | 'copy-share-link' | 'copy-url';

const actions = computed<Array<ActionDropdownItem<CardAction>>>(() => [
	{ id: 'open', label: i18n.baseText('mcpServers.actions.open') },
	{ id: 'copy-share-link', label: i18n.baseText('mcpServers.actions.copyShareLink') },
	{ id: 'copy-url', label: i18n.baseText('mcpServers.actions.copyUrl') },
]);

// `null`: the user can list the servers but cannot read them, so the card hides the count.
const connectionsLabel = computed(() => {
	const count = props.server.connectionCount;
	if (count === null) return '';
	return count === 0
		? i18n.baseText('mcpServers.card.notShared')
		: i18n.baseText('mcpServers.card.connected', { interpolate: { count: String(count) } });
});

const hasTools = computed(() => (props.server.toolCount ?? 0) > 0);
const fileCount = computed(() => props.server.fileCount ?? 0);
const eventCount = computed(() => props.server.events?.length ?? 0);
/** The server serves nothing yet: no tool, file, or event. Unknown counts show nothing. */
const isEmpty = computed(
	() => props.server.toolCount === 0 && fileCount.value === 0 && eventCount.value === 0,
);
const filesLabel = computed(() =>
	i18n.baseText('mcpServers.card.files', {
		interpolate: { count: String(fileCount.value) },
		adjustToNumber: fileCount.value,
	}),
);

/** A server that was never published has no badge. */
const publishBadge = computed(() => {
	const { status, hasPendingChanges } = props.server.publishState;
	if (status !== 'published') return null;
	return hasPendingChanges
		? {
				variant: 'warning' as const,
				label: i18n.baseText('mcpServers.publish.badge.pendingChanges'),
			}
		: { variant: 'success' as const, label: i18n.baseText('mcpServers.publish.badge.published') };
});

function onAction(action: CardAction) {
	if (action === 'open') emit('open');
	if (action === 'copy-share-link') emit('copyShareLink');
	if (action === 'copy-url') emit('copyUrl');
}
</script>

<template>
	<RouterLink :to="to" :class="$style.link" data-test-id="mcp-server-card-link">
		<N8nCard :class="$style.card" data-test-id="mcp-server-card">
			<template #header>
				<div :class="$style.heading">
					<N8nText tag="h2" bold :class="$style.name" data-test-id="mcp-server-card-name">
						{{ server.name }}
					</N8nText>
					<N8nBadge
						v-if="publishBadge"
						:variant="publishBadge.variant"
						size="xsmall"
						:class="$style.badge"
						data-test-id="mcp-server-card-publish-badge"
					>
						{{ publishBadge.label }}
					</N8nBadge>
				</div>
				<div :class="$style.actions" data-test-id="mcp-server-card-actions" @click.stop.prevent>
					<N8nActionDropdown
						:items="actions"
						:aria-label="i18n.baseText('mcpServers.server.menu')"
						placement="bottom-end"
						@select="onAction"
					/>
				</div>
			</template>
			<N8nText size="small" color="text-light" :class="$style.description">
				{{ server.description || i18n.baseText('mcpServers.card.noDescription') }}
			</N8nText>
			<template #footer>
				<div :class="$style.footer">
					<div :class="$style.footerRow">
						<div v-if="hasTools || fileCount > 0 || eventCount > 0" :class="$style.contents">
							<div v-if="hasTools" :class="$style.pill" @click.stop.prevent>
								<McpServerItemsPill
									:server="{ ...server, toolCount: server.toolCount ?? 0 }"
									data-test-id="mcp-server-card-items-pill"
								/>
							</div>
							<N8nText
								v-if="fileCount > 0"
								size="xsmall"
								color="text-light"
								data-test-id="mcp-server-card-files"
							>
								{{ filesLabel }}
							</N8nText>
							<N8nText
								v-if="eventCount > 0"
								size="xsmall"
								color="text-light"
								data-test-id="mcp-server-card-events"
							>
								{{
									i18n.baseText('mcpServers.card.events', {
										interpolate: { count: String(eventCount) },
										adjustToNumber: eventCount,
									})
								}}
							</N8nText>
						</div>
						<N8nText
							v-else-if="isEmpty"
							size="xsmall"
							color="text-light"
							data-test-id="mcp-server-card-empty"
						>
							{{ i18n.baseText('mcpServers.card.empty') }}
						</N8nText>
						<span v-else />
						<N8nText
							v-if="connectionsLabel"
							size="xsmall"
							color="text-light"
							data-test-id="mcp-server-card-connections"
						>
							{{ connectionsLabel }}
						</N8nText>
					</div>
				</div>
			</template>
		</N8nCard>
	</RouterLink>
</template>

<style lang="scss" module>
.link {
	display: block;
	height: 100%;
	color: inherit;
	text-decoration: none;
}

.card {
	flex-direction: column;
	align-items: stretch;
	gap: var(--spacing--xs);
	height: 100%;
}

.heading {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.badge {
	flex-shrink: 0;
}

.name {
	min-width: 0;
	font-size: var(--font-size--sm);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.actions,
.pill {
	cursor: default;
}

.contents {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
	min-width: 0;
}

.description {
	display: -webkit-box;
	-webkit-line-clamp: 2;
	-webkit-box-orient: vertical;
	overflow: hidden;
	margin-top: var(--spacing--2xs);
}

.footer {
	width: 100%;
	margin-top: var(--spacing--2xs);
	padding-top: var(--spacing--xs);
	border-top: var(--border);
}

/* As tall as the pill with or without it, so the dividers of one grid row line up. */
.footerRow {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	min-height: var(--height--sm);
}
</style>
