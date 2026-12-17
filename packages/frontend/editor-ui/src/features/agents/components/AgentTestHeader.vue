<script setup lang="ts">
import { N8nBreadcrumbs, N8nButton, N8nIcon, N8nIconButton, N8nTooltip } from '@n8n/design-system';
import type { PathItem } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { useAgentTelemetry } from '../composables/useAgentTelemetry';
import AgentSessionHistoryDropdown from './AgentSessionHistoryDropdown.vue';

interface SessionOption {
	id: string;
	title: string;
	disabled?: boolean;
	label?: string;
	updatedAt?: string;
}

const props = withDefaults(
	defineProps<{
		agentId: string;
		agentName: string;
		agentHref: string;
		sessionTitle: string;
		sessionOptions: SessionOption[];
		hasTrace: boolean;
		canDeleteSession?: boolean;
		isDeletingSession?: boolean;
	}>(),
	{ canDeleteSession: false, isDeletingSession: false },
);

const emit = defineEmits<{
	back: [];
	'delete-session': [sessionId: string];
	'new-session': [];
	'session-select': [sessionId: string];
	'view-trace': [];
}>();

const i18n = useI18n();
const agentTelemetry = useAgentTelemetry();

const breadcrumbItems = computed<PathItem[]>(function getBreadcrumbItems() {
	return [
		{
			id: 'agent',
			label: props.agentName,
			href: props.agentHref,
		},
	];
});

function goToSessionTrace() {
	emit('view-trace');
}

function createNewSession() {
	agentTelemetry.trackClickedNewTestChat({ agentId: props.agentId, source: 'standalone' });
	emit('new-session');
}
</script>

<template>
	<header :class="$style.header" data-testid="agent-preview-page-header">
		<div :class="$style.titleGroup">
			<N8nBreadcrumbs
				:items="breadcrumbItems"
				theme="medium"
				:highlight-last-item="false"
				@item-selected="emit('back')"
			>
				<template #append>
					<span :class="$style.crumbSeparator" aria-hidden="true">/</span>
					<AgentSessionHistoryDropdown
						:session-options="props.sessionOptions"
						:can-delete-session="props.canDeleteSession"
						:is-deleting-session="props.isDeletingSession"
						@select="emit('session-select', $event)"
						@delete="emit('delete-session', $event)"
					>
						<template #trigger>
							<N8nButton
								variant="ghost"
								size="small"
								:class="$style.sessionTitle"
								:aria-label="i18n.baseText('agentSessions.sessionName')"
							>
								<span :class="$style.sessionTitleLabel">{{
									props.sessionTitle || i18n.baseText('agents.builder.chat.newChat.label')
								}}</span>
								<N8nIcon icon="chevron-down" color="text-light" :size="12" />
							</N8nButton>
						</template>
					</AgentSessionHistoryDropdown>
				</template>
			</N8nBreadcrumbs>
		</div>

		<div :class="$style.actions">
			<slot name="actions" />
			<N8nTooltip
				v-if="props.hasTrace"
				:content="i18n.baseText('agents.builder.preview.viewSession')"
			>
				<N8nIconButton
					icon="list-tree"
					variant="ghost"
					size="medium"
					:aria-label="i18n.baseText('agents.builder.preview.viewSession')"
					data-testid="agent-preview-view-trace"
					@click="goToSessionTrace"
				/>
			</N8nTooltip>
			<N8nButton
				variant="outline"
				size="medium"
				icon="message-circle-plus"
				:label="i18n.baseText('agents.builder.chat.newChat.label')"
				data-testid="agent-preview-new-chat-btn"
				@click="createNewSession"
			/>
		</div>
	</header>
</template>

<style lang="scss" module>
.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	height: var(--height--4xl);
	padding: var(--spacing--xs) var(--spacing--md);
	background-color: var(--background--surface);
	border-bottom: var(--border);
	flex-shrink: 0;
}

.titleGroup {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
	flex: 1;
}

.sessionTitle {
	min-width: 0;
	max-width: 40rem;
	padding-inline: var(--spacing--2xs);
}
.sessionTitleLabel {
	display: block;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-size: var(--font-size--sm);
}

.crumbSeparator {
	color: var(--border-color);
	margin-inline: var(--spacing--4xs);
	user-select: none;
	font-size: var(--font-size--xl);
}

.actions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
}
</style>
