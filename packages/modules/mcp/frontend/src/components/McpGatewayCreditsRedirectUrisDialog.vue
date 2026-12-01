<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from '@n8n/i18n';
import { MCP_GATEWAY_CREDITS_MAX_ALLOWED_REDIRECT_URIS } from '@n8n/api-types';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
} from '@n8n/design-system';
import { createUrlDraft, validateHttpsRedirectUri, type UrlDraft } from '../redirect-uris.utils';
import McpUrlListEditor from './McpUrlListEditor.vue';

const props = defineProps<{
	open: boolean;
	/** The saved redirect URIs of apps outside n8n that run on other servers. */
	uris: string[];
	saving?: boolean;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
	/** Emits the new list. An empty list allows no app on another server. */
	save: [uris: string[]];
}>();

const i18n = useI18n();

const drafts = ref<UrlDraft[]>([createUrlDraft()]);

// Show the saved list each time the dialog opens, and again after a save changes it. Watch the
// content, not the array: other settings saves replace the array and must not drop typed URIs.
watch(
	[() => props.open, () => props.uris.join('\n')],
	([open]) => {
		if (!open) return;
		drafts.value =
			props.uris.length > 0 ? props.uris.map((uri) => createUrlDraft(uri)) : [createUrlDraft()];
	},
	{ immediate: true },
);

const trimmedDrafts = computed(() =>
	drafts.value.map((draft) => draft.value.trim()).filter((uri) => uri.length > 0),
);

const validationError = computed(() => {
	for (const uri of trimmedDrafts.value) {
		const error = validateHttpsRedirectUri(uri);
		if (error) {
			return i18n.baseText(`settings.mcp.gatewayCredits.redirectUris.validation.${error}`, {
				interpolate: { url: uri },
			});
		}
	}
	return null;
});

const onCancel = () => emit('update:open', false);
const onSave = () => emit('save', trimmedDrafts.value);
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		:header="i18n.baseText('settings.mcp.gatewayCredits.redirectUris.dialog.title')"
		data-test-id="mcp-gateway-credits-redirect-uris-dialog"
		@update:open="emit('update:open', $event)"
	>
		<N8nDialogBody>
			<N8nDialogDescription>
				{{
					i18n.baseText('settings.mcp.gatewayCredits.redirectUris.dialog.description', {
						interpolate: { max: String(MCP_GATEWAY_CREDITS_MAX_ALLOWED_REDIRECT_URIS) },
					})
				}}
			</N8nDialogDescription>
			<McpUrlListEditor
				v-model:drafts="drafts"
				:class="$style.editor"
				:label="i18n.baseText('settings.mcp.gatewayCredits.redirectUris.dialog.label')"
				:placeholder="i18n.baseText('settings.mcp.gatewayCredits.redirectUris.dialog.placeholder')"
				:add-label="i18n.baseText('settings.mcp.gatewayCredits.redirectUris.dialog.add')"
				:error="validationError"
				:max-count="MCP_GATEWAY_CREDITS_MAX_ALLOWED_REDIRECT_URIS"
				test-id-prefix="mcp-gateway-credits-redirect-uri"
			/>
		</N8nDialogBody>

		<N8nDialogFooter>
			<N8nButton variant="outline" :label="i18n.baseText('generic.cancel')" @click="onCancel" />
			<N8nButton
				variant="solid"
				:label="i18n.baseText('generic.save')"
				:disabled="!!validationError"
				:loading="saving"
				data-test-id="mcp-gateway-credits-redirect-uris-save"
				@click="onSave"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.editor {
	padding-block-start: var(--spacing--sm);
}
</style>
