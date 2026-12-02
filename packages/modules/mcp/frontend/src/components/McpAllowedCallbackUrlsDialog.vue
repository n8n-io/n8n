<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { CollapsibleRoot } from 'reka-ui';
import { useI18n } from '@n8n/i18n';
import {
	N8nAnimatedCollapsibleContent,
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nRadioGroup,
	N8nRadioGroupItem,
} from '@n8n/design-system';
import { createUrlDraft, validateRedirectUri, type UrlDraft } from '../redirect-uris.utils';
import McpUrlListEditor from './McpUrlListEditor.vue';

type UrlMode = 'all' | 'trusted';

const props = defineProps<{
	open: boolean;
	/** Currently persisted allow-list; empty means every callback URL is allowed. */
	uris: string[];
	saving?: boolean;
}>();

const emit = defineEmits<{
	'update:open': [value: boolean];
	/** Emits the new allow-list; empty array = allow all. */
	save: [uris: string[]];
}>();

const i18n = useI18n();

const mode = ref<UrlMode>('all');

// Rows carry their own identity: keyed by index, removing a middle row would
// re-key every row below it and defeat the enter/leave transitions.
const drafts = ref<UrlDraft[]>([createUrlDraft()]);

function resetFromUris() {
	mode.value = props.uris.length > 0 ? 'trusted' : 'all';
	drafts.value =
		props.uris.length > 0 ? props.uris.map((uri) => createUrlDraft(uri)) : [createUrlDraft()];
}

// Sync when the dialog opens AND whenever the persisted list changes while open:
// the allow-list is loaded async, so a dialog opened before that resolves must
// pick up the loaded value rather than keep the default "All" (which would erase
// an existing trusted list on save). The store only mutates `uris` via load or a
// successful save (which closes the dialog), so this never clobbers live edits.
watch(
	[() => props.open, () => props.uris],
	([open]) => {
		if (!open) return;
		resetFromUris();
	},
	{ immediate: true },
);

const trimmedDrafts = computed(() =>
	drafts.value.map((draft) => draft.value.trim()).filter((uri) => uri.length > 0),
);

const validationError = computed(() => {
	if (mode.value !== 'trusted') return null;
	for (const uri of trimmedDrafts.value) {
		const error = validateRedirectUri(uri);
		if (error) {
			return i18n.baseText(`settings.mcp.allowedRedirectUris.validation.${error}`, {
				interpolate: { url: uri },
			});
		}
	}
	return null;
});

const result = computed(() => (mode.value === 'all' ? [] : trimmedDrafts.value));

const canSave = computed(() => {
	if (validationError.value) return false;
	if (mode.value === 'trusted' && trimmedDrafts.value.length === 0) return false;
	// Saving an unchanged selection (e.g. the default "All") is allowed and
	// idempotent, so the user never has to tweak something just to enable Save.
	return true;
});

const onCancel = () => emit('update:open', false);
const onSave = () => emit('save', result.value);
</script>

<template>
	<N8nDialog
		:open="open"
		size="medium"
		:header="i18n.baseText('settings.mcp.callbackUrls.dialog.title')"
		data-test-id="mcp-callback-urls-dialog"
		@update:open="emit('update:open', $event)"
	>
		<N8nDialogBody>
			<N8nDialogDescription>
				{{ i18n.baseText('settings.mcp.callbackUrls.dialog.description') }}
			</N8nDialogDescription>
			<div :class="$style.body">
				<N8nRadioGroup v-model="mode" orientation="vertical" :class="$style.modes">
					<div
						v-for="option in ['all', 'trusted'] as const"
						:key="option"
						:class="[$style['mode-card'], mode === option && $style['mode-card-active']]"
						:data-test-id="`mcp-callback-urls-mode-${option}`"
						@click="mode = option"
					>
						<N8nRadioGroupItem
							:value="option"
							:label="i18n.baseText(`settings.mcp.callbackUrls.mode.${option}.label`)"
							:description="i18n.baseText(`settings.mcp.callbackUrls.mode.${option}.description`)"
						/>
					</div>
				</N8nRadioGroup>

				<!-- The URL list unfolds with the settings-surface blur motion (the same
			     N8nSettingsRow's expand region uses) so the dialog grows and shrinks
			     with it instead of jumping between the two heights. -->
				<CollapsibleRoot :open="mode === 'trusted'">
					<N8nAnimatedCollapsibleContent
						:class="$style['trusted-content']"
						blur
						data-test-id="mcp-callback-urls-trusted"
					>
						<div :class="$style.trusted">
							<McpUrlListEditor
								v-model:drafts="drafts"
								:label="i18n.baseText('settings.mcp.callbackUrls.trusted.label')"
								:placeholder="i18n.baseText('settings.mcp.callbackUrls.trusted.placeholder')"
								:add-label="i18n.baseText('settings.mcp.callbackUrls.trusted.addUrl')"
								:error="validationError"
								test-id-prefix="mcp-callback-url"
							/>
						</div>
					</N8nAnimatedCollapsibleContent>
				</CollapsibleRoot>
			</div>
		</N8nDialogBody>

		<N8nDialogFooter>
			<N8nButton variant="outline" :label="i18n.baseText('generic.cancel')" @click="onCancel" />
			<N8nButton
				variant="solid"
				:label="i18n.baseText('settings.mcp.callbackUrls.dialog.save')"
				:disabled="!canSave"
				:loading="saving"
				data-test-id="mcp-callback-urls-save"
				@click="onSave"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
/* No flex gap here: the collapsible root stays in the flow while closed, so a
   gap would leave a blank band under the cards and snap shut a frame after the
   slide-up ends. The section's own top padding travels with the animated height. */
.body {
	display: flex;
	flex-direction: column;
}

.modes {
	display: grid;
	grid-template-columns: 1fr;
	gap: var(--spacing--xs);
}

.mode-card {
	padding: var(--spacing--sm);
	border: var(--border);
	border-radius: var(--radius--lg);
	cursor: pointer;
}

.mode-card-active {
	border-color: var(--color--primary);
}

/* The collapsible clips its overflow while it animates, which would cut the
   inputs' focus ring at the dialog edges. Widen the clip box past the ring and
   pull the content back in with matching padding. */
.trusted-content {
	margin-inline: calc(-1 * var(--spacing--3xs));
	padding-inline: var(--spacing--3xs);
}

/* The section's own top padding travels with the animated height. */
.trusted {
	padding-block-start: var(--spacing--sm);
}
</style>
