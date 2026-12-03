<script setup lang="ts">
import type { McpServerToolDetailResponse, McpServerToolResponse } from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nIcon,
	N8nMarkdown,
	N8nText,
} from '@n8n/design-system';
import { N8nLoading } from '@n8n/design-system/legacy';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

// A read-only view of one skill of the server. The builder edits a skill on the Skills page.
const props = defineProps<{
	skill: McpServerToolResponse | null;
	detail: McpServerToolDetailResponse | null;
	detailLoading: boolean;
	detailError: boolean;
	canUpdate: boolean;
	removing: boolean;
	/** The Skills page with this skill open. `null` for a skill that the server cannot serve. */
	skillHref: string | null;
}>();

const emit = defineEmits<{
	close: [];
	remove: [];
	'retry-detail': [];
}>();

const i18n = useI18n();

const content = computed(() =>
	props.detail && props.detail.id === props.skill?.id ? (props.detail.skill ?? null) : null,
);

function openSkill() {
	if (props.skillHref) window.open(props.skillHref, '_blank', 'noopener,noreferrer');
}

function onOpenChange(open: boolean) {
	if (!open && !props.removing) emit('close');
}
</script>

<template>
	<N8nDialog
		:open="skill !== null"
		size="xlarge"
		:aria-description="i18n.baseText('mcpServers.skills.dialog.ariaDescription')"
		data-test-id="mcp-skill-dialog"
		@update:open="onOpenChange"
	>
		<template v-if="skill">
			<N8nDialogHeader>
				<div :class="$style.header">
					<N8nIcon icon="book-open" :size="18" :class="$style.icon" />
					<N8nDialogTitle>{{ skill.toolName }}</N8nDialogTitle>
				</div>
			</N8nDialogHeader>

			<N8nDialogBody :class="$style.body">
				<N8nCallout
					v-if="skill.brokenReason"
					theme="warning"
					data-test-id="mcp-skill-dialog-broken"
				>
					{{
						i18n.baseText(
							`mcpServers.skills.broken.${skill.brokenReason === 'moved' ? 'moved' : 'deleted'}`,
						)
					}}
				</N8nCallout>
				<N8nLoading v-else-if="detailLoading" :rows="4" />
				<div v-else-if="detailError" :class="$style.error">
					<N8nText color="text-light">{{
						i18n.baseText('mcpServers.skills.dialog.loadError')
					}}</N8nText>
					<N8nButton
						variant="outline"
						size="small"
						:label="i18n.baseText('generic.retry')"
						data-test-id="mcp-skill-dialog-retry"
						@click="emit('retry-detail')"
					/>
				</div>
				<template v-else-if="content">
					<div :class="$style.block">
						<N8nText size="small" bold>
							{{ i18n.baseText('mcpServers.skills.dialog.whenToUse') }}
						</N8nText>
						<N8nText size="small" data-test-id="mcp-skill-dialog-description">
							{{ content.description }}
						</N8nText>
					</div>
					<div :class="$style.block">
						<N8nText size="small" bold>
							{{ i18n.baseText('mcpServers.skills.dialog.whatItDoes') }}
						</N8nText>
						<!-- The text scrolls inside the box. The bottom-right corner resizes it. -->
						<div :class="$style.markdown" data-test-id="mcp-skill-dialog-instructions">
							<N8nMarkdown :content="content.instructions" />
						</div>
					</div>
					<div v-if="content.files.length > 0" :class="$style.block">
						<N8nText size="small" bold>
							{{ i18n.baseText('mcpServers.skills.dialog.files') }}
						</N8nText>
						<ul :class="$style.files" data-test-id="mcp-skill-dialog-files">
							<li v-for="file in content.files" :key="file" :class="$style.file">
								<N8nIcon icon="file-text" size="small" />
								<N8nText size="small">{{ file }}</N8nText>
							</li>
						</ul>
					</div>
				</template>
			</N8nDialogBody>

			<N8nDialogFooter>
				<div :class="$style.footer">
					<div>
						<N8nButton
							v-if="canUpdate"
							variant="ghost"
							icon="trash-2"
							:label="i18n.baseText('mcpServers.skills.remove')"
							:loading="removing"
							data-test-id="mcp-skill-dialog-remove"
							data-attr="mcp-skill-dialog-remove"
							@click="emit('remove')"
						/>
					</div>
					<div :class="$style.actions">
						<N8nButton
							variant="outline"
							:label="i18n.baseText('generic.close')"
							data-test-id="mcp-skill-dialog-close"
							@click="emit('close')"
						/>
						<N8nButton
							v-if="skillHref"
							variant="solid"
							icon="external-link"
							:label="i18n.baseText('mcpServers.skills.dialog.open')"
							data-test-id="mcp-skill-dialog-open"
							@click="openSkill"
						/>
					</div>
				</div>
			</N8nDialogFooter>
		</template>
	</N8nDialog>
</template>

<style lang="scss" module>
.header {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.icon {
	color: var(--text-color--subtle);
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
}

.block {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

// The box has a maximum height: the text scrolls inside, and the builder can drag the
// bottom-right corner to resize it. After a drag, the box keeps its new height, also above
// the maximum.
.markdown {
	max-height: var(--spacing--5xl);
	min-height: var(--spacing--3xl);
	overflow-y: auto;
	resize: vertical;
	padding: var(--spacing--xs) var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--subtle);

	&[style*='height'] {
		max-height: none;
	}
}

.files {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.file {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.error {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
}

.footer {
	display: flex;
	align-items: center;
	justify-content: space-between;
	width: 100%;
}

.actions {
	display: flex;
	gap: var(--spacing--2xs);
}
</style>
