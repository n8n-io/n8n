<script lang="ts" setup>
import { KNOWLEDGE_TEXT_FILE_EXTENSIONS, type KnowledgeCollectionFileDto } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nFormInput,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref, watch } from 'vue';

import { useCollectionsStore } from '@/features/shared/knowledge/collections.store';

/** Writes a text file into a collection, for fixed text that the builder does not have as a file. */
const props = defineProps<{
	open: boolean;
	projectId: string;
	collectionId: string;
}>();

const emit = defineEmits<{
	'update:open': [open: boolean];
	created: [file: KnowledgeCollectionFileDto];
}>();

const i18n = useI18n();
const toast = useToast();
const collectionsStore = useCollectionsStore();

const fileName = ref('');
const content = ref('');
const saving = ref(false);

watch(
	() => props.open,
	(open) => {
		if (!open) return;
		fileName.value = '';
		content.value = '';
	},
);

/** A name without an allowed extension gets `.md`. */
const finalName = computed(() => {
	const name = fileName.value.trim();
	if (!name) return '';
	return KNOWLEDGE_TEXT_FILE_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext))
		? name
		: `${name}.md`;
});
const MAX_FILE_NAME_LENGTH = 255;
const nameTooLong = computed(() => finalName.value.length > MAX_FILE_NAME_LENGTH);
const canSubmit = computed(
	() => finalName.value !== '' && !nameTooLong.value && content.value.trim() !== '',
);

function onOpenChange(open: boolean) {
	// A save that is still running owns the dialog: it closes it when it succeeds.
	if (!open && saving.value) return;
	emit('update:open', open);
}

async function handleSubmit() {
	if (!canSubmit.value || saving.value) return;
	saving.value = true;
	try {
		const file = await collectionsStore.createCollectionTextFile(
			props.projectId,
			props.collectionId,
			{ fileName: finalName.value, content: content.value },
		);
		emit('created', file);
		emit('update:open', false);
	} catch (error) {
		toast.showError(error, i18n.baseText('settings.context.collections.textFile.error'));
	} finally {
		saving.value = false;
	}
}
</script>

<template>
	<N8nDialog
		:open="open"
		:header="i18n.baseText('settings.context.collections.textFile.title')"
		:disable-outside-pointer-events="true"
		data-test-id="collection-text-file-dialog"
		@update:open="onOpenChange"
	>
		<N8nDialogBody :class="$style.form">
			<div>
				<N8nFormInput
					v-model="fileName"
					name="text-file-name"
					focus-initially
					required
					:label="i18n.baseText('settings.context.collections.textFile.name.label')"
					placeholder="refund-policy.md"
					:maxlength="MAX_FILE_NAME_LENGTH"
					data-test-id="collection-text-file-name"
				/>
				<N8nText v-if="nameTooLong" size="small" color="danger">
					{{
						i18n.baseText('settings.context.collections.textFile.name.tooLong', {
							interpolate: { max: MAX_FILE_NAME_LENGTH },
						})
					}}
				</N8nText>
				<N8nText v-else size="small" color="text-light">
					{{ i18n.baseText('settings.context.collections.textFile.name.hint') }}
				</N8nText>
			</div>
			<N8nFormInput
				v-model="content"
				name="text-file-content"
				type="textarea"
				required
				:label="i18n.baseText('settings.context.collections.textFile.content.label')"
				:autosize="{ minRows: 8, maxRows: 20 }"
				data-test-id="collection-text-file-content"
			/>
		</N8nDialogBody>
		<N8nDialogFooter>
			<N8nButton
				variant="outline"
				:label="i18n.baseText('generic.cancel')"
				:disabled="saving"
				@click="emit('update:open', false)"
			/>
			<N8nButton
				:loading="saving"
				:disabled="!canSubmit"
				:label="i18n.baseText('settings.context.collections.textFile.submit')"
				data-test-id="collection-text-file-submit"
				@click="handleSubmit"
			/>
		</N8nDialogFooter>
	</N8nDialog>
</template>

<style lang="scss" module>
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}
</style>
