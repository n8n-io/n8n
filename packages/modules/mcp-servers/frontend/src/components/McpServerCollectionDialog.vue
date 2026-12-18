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
	N8nLoading2,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

// A read-only view of one collection of the server: the files that AI clients read. The builder
// manages the files on the collection page.
const props = defineProps<{
	collection: McpServerToolResponse | null;
	detail: McpServerToolDetailResponse | null;
	detailLoading: boolean;
	detailError: boolean;
	canUpdate: boolean;
	removing: boolean;
	/** The collection page. `null` for a collection that the server cannot serve. */
	collectionHref: string | null;
}>();

const emit = defineEmits<{
	close: [];
	remove: [];
	'retry-detail': [];
}>();

const i18n = useI18n();

const content = computed(() =>
	props.detail && props.detail.id === props.collection?.id
		? (props.detail.collection ?? null)
		: null,
);

function onOpenChange(open: boolean) {
	if (!open && !props.removing) emit('close');
}
</script>

<template>
	<N8nDialog
		:open="collection !== null"
		size="large"
		:aria-description="i18n.baseText('mcpServers.collections.dialog.ariaDescription')"
		data-test-id="mcp-collection-dialog"
		@update:open="onOpenChange"
	>
		<template v-if="collection">
			<N8nDialogHeader>
				<div :class="$style.header">
					<N8nIcon icon="book-open" :size="18" :class="$style.icon" />
					<N8nDialogTitle>{{ collection.toolName }}</N8nDialogTitle>
				</div>
			</N8nDialogHeader>

			<N8nDialogBody :class="$style.body">
				<N8nCallout
					v-if="collection.brokenReason"
					theme="warning"
					data-test-id="mcp-collection-dialog-broken"
				>
					{{
						i18n.baseText(
							`mcpServers.collections.broken.${collection.brokenReason === 'moved' ? 'moved' : 'deleted'}`,
						)
					}}
				</N8nCallout>
				<N8nLoading2 v-else-if="detailLoading" :rows="3" />
				<div v-else-if="detailError" :class="$style.row">
					<N8nText color="text-light">{{
						i18n.baseText('mcpServers.collections.dialog.loadError')
					}}</N8nText>
					<N8nButton
						variant="outline"
						size="small"
						:label="i18n.baseText('generic.retry')"
						@click="emit('retry-detail')"
					/>
				</div>
				<template v-else-if="content">
					<N8nText v-if="content.description" size="small">{{ content.description }}</N8nText>
					<N8nText size="small" bold>{{
						i18n.baseText('mcpServers.collections.dialog.files')
					}}</N8nText>
					<N8nText v-if="content.files.length === 0" size="small" color="text-light">
						{{ i18n.baseText('mcpServers.collections.dialog.noFiles') }}
					</N8nText>
					<ul v-else :class="$style.files" data-test-id="mcp-collection-dialog-files">
						<li v-for="file in content.files" :key="file.fileId" :class="$style.row">
							<N8nIcon icon="file-text" size="small" />
							<N8nText size="small">{{ file.name }}</N8nText>
						</li>
					</ul>
				</template>
				<N8nText v-else-if="detail" size="small" color="text-light">
					{{ i18n.baseText('mcpServers.collections.dialog.loadError') }}
				</N8nText>
			</N8nDialogBody>

			<N8nDialogFooter>
				<div :class="$style.footer">
					<div>
						<N8nButton
							v-if="canUpdate"
							variant="ghost"
							icon="trash-2"
							:label="i18n.baseText('mcpServers.collections.remove')"
							:loading="removing"
							data-test-id="mcp-collection-dialog-remove"
							@click="emit('remove')"
						/>
					</div>
					<div :class="$style.actions">
						<N8nButton
							variant="outline"
							:label="i18n.baseText('generic.close')"
							:disabled="removing"
							@click="emit('close')"
						/>
						<N8nButton
							v-if="collectionHref"
							variant="solid"
							icon="external-link"
							:label="i18n.baseText('mcpServers.collections.dialog.open')"
							:href="collectionHref"
							target="_blank"
							data-test-id="mcp-collection-dialog-open"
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
	gap: var(--spacing--xs);
}

.files {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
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
