<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nInput,
	N8nInputLabel,
	N8nText,
} from '@n8n/design-system';

const open = ref(false);
const submitted = ref(false);
const name = ref('My workflow');

const nameInput = useTemplateRef<{ focus: () => void }>('name-input');
const nameInvalid = computed(() => submitted.value && !name.value.trim());

watch(open, (isOpen) => {
	if (isOpen) submitted.value = false;
});

/** Puts focus on the first input when the dialog opens. */
function onOpenAutoFocus(event: Event) {
	event.preventDefault();
	nameInput.value?.focus();
}

/** Saves the name and closes the dialog. */
function onSubmit() {
	submitted.value = true;
	if (nameInvalid.value) {
		void nextTick(() => nameInput.value?.focus());
		return;
	}
	open.value = false;
}
</script>

<template>
	<div>
		<N8nButton label="Rename workflow" @click="open = true" />
		<N8nDialog
			v-model:open="open"
			header="Rename workflow"
			size="small"
			@open-auto-focus="onOpenAutoFocus"
		>
			<form novalidate @submit.prevent="onSubmit">
				<N8nDialogBody>
					<N8nInputLabel label="Name" input-name="dialog-demo-name" required>
						<N8nInput
							ref="name-input"
							id="dialog-demo-name"
							v-model="name"
							required
							:aria-invalid="nameInvalid || undefined"
							:aria-describedby="nameInvalid ? 'dialog-demo-name-error' : undefined"
						/>
						<N8nText v-if="nameInvalid" id="dialog-demo-name-error" size="small" color="danger">
							Enter a name.
						</N8nText>
					</N8nInputLabel>
				</N8nDialogBody>
				<N8nDialogFooter>
					<N8nButton variant="outline" label="Cancel" @click="open = false" />
					<N8nButton type="submit" label="Save" />
				</N8nDialogFooter>
			</form>
		</N8nDialog>
	</div>
</template>
