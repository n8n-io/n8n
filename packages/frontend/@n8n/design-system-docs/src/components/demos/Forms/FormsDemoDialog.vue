<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue';
import {
	N8nButton,
	N8nDialog,
	N8nDialogBody,
	N8nDialogFooter,
	N8nFormField,
	N8nIconButton,
	N8nInput,
	N8nTooltip,
} from '@n8n/design-system';

interface Skill {
	id: number;
	name: string;
	description: string;
}

const savedSkills = ref<Skill[]>([
	{
		id: 1,
		name: 'Summarize emails',
		description: 'Write a short summary of each new email in the inbox.',
	},
]);
let nextSkillId = 2;

const nameInput = useTemplateRef<InstanceType<typeof N8nInput>>('nameInput');
const open = ref(false);
const isSaving = ref(false);
const form = ref<Omit<Skill, 'id'> & { id?: number }>({ name: '', description: '' });

const isEditing = computed(() => Boolean(form.value.id));
const title = computed(() => (isEditing.value ? 'Edit skill' : 'Add skill'));
const submitLabel = computed(() => (isEditing.value ? 'Save skill' : 'Add skill'));

/** Opens the dialog with an empty form. */
function openAdd() {
	form.value = { name: '', description: '' };
	open.value = true;
}

/** Opens the dialog with the saved values of the skill. */
function openEdit(skill: Skill) {
	form.value = { ...skill };
	open.value = true;
}

/** Puts focus on the first field when the dialog opens. */
function onOpenAutoFocus(event: Event) {
	event.preventDefault();
	nameInput.value?.focus();
}

/** Simulates a save request, then closes the dialog. */
async function onSubmit() {
	if (isSaving.value) return;

	const draft = { ...form.value };
	isSaving.value = true;
	await new Promise((resolve) => setTimeout(resolve, 1000));
	if (draft.id === undefined) {
		savedSkills.value.push({ ...draft, id: nextSkillId++ });
	} else {
		const saved = { ...draft, id: draft.id };
		savedSkills.value = savedSkills.value.map((skill) => (skill.id === saved.id ? saved : skill));
	}
	isSaving.value = false;
	open.value = false;
}

/** Removes the skill and closes the dialog. */
function onRemove() {
	savedSkills.value = savedSkills.value.filter((skill) => skill.id !== form.value.id);
	open.value = false;
}
</script>

<template>
	<div>
		<div :class="$style.triggers">
			<N8nButton label="Add skill" :disabled="isSaving" @click="openAdd" />
			<N8nButton
				v-for="skill in savedSkills"
				:key="skill.id"
				variant="outline"
				:disabled="isSaving"
				@click="openEdit(skill)"
			>
				Edit {{ skill.name }}
			</N8nButton>
		</div>
		<N8nDialog v-model:open="open" :header="title" size="medium" @open-auto-focus="onOpenAutoFocus">
			<form @submit.prevent="onSubmit">
				<N8nDialogBody :class="$style.form">
					<N8nFormField v-slot="{ controlProps }" label="Name" required>
						<N8nInput ref="nameInput" v-model="form.name" v-bind="controlProps" required />
					</N8nFormField>
					<N8nFormField
						v-slot="{ controlProps }"
						label="Description"
						hint="Tell the agent when to use this skill."
					>
						<N8nInput v-model="form.description" v-bind="controlProps" type="textarea" :rows="3" />
					</N8nFormField>
				</N8nDialogBody>
				<N8nDialogFooter :class="$style.footer">
					<N8nTooltip v-if="isEditing" content="Remove skill">
						<N8nIconButton
							icon="trash-2"
							variant="ghost"
							aria-label="Remove skill"
							:disabled="isSaving"
							@click="onRemove"
						/>
					</N8nTooltip>
					<div :class="$style.actions">
						<N8nButton
							variant="outline"
							label="Cancel"
							:disabled="isSaving"
							@click="open = false"
						/>
						<N8nButton type="submit" :label="submitLabel" :loading="isSaving" />
					</div>
				</N8nDialogFooter>
			</form>
		</N8nDialog>
	</div>
</template>

<style module lang="scss">
.triggers {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}

.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
}

.footer {
	justify-content: space-between;
}

.actions {
	display: flex;
	gap: var(--spacing--2xs);
	margin-left: auto;
}
</style>
