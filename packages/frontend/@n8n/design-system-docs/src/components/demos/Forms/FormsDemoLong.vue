<script setup lang="ts">
import { ref } from 'vue';
import {
	N8nButton,
	N8nForm,
	N8nFormField,
	N8nFormSection,
	N8nInput,
	N8nSelect2,
} from '@n8n/design-system';

const firstName = ref('');
const lastName = ref('');
const email = ref('');
const company = ref('');
const role = ref('');
const roles = [
	{ label: 'Engineering', value: 'engineering' },
	{ label: 'Operations', value: 'operations' },
	{ label: 'Sales', value: 'sales' },
];
</script>

<template>
	<form :class="$style.form" @submit.prevent>
		<N8nForm>
			<N8nFormSection title="Personal details" layout="column">
				<N8nFormField v-slot="{ controlProps }" label="First name" required>
					<N8nInput v-model="firstName" v-bind="controlProps" autocomplete="given-name" required />
				</N8nFormField>
				<N8nFormField v-slot="{ controlProps }" label="Last name" required>
					<N8nInput v-model="lastName" v-bind="controlProps" autocomplete="family-name" required />
				</N8nFormField>
				<N8nFormField v-slot="{ controlProps }" label="Email" required :class="$style.fullRow">
					<N8nInput
						v-model="email"
						v-bind="controlProps"
						type="email"
						autocomplete="email"
						required
					/>
				</N8nFormField>
			</N8nFormSection>
			<N8nFormSection title="Work" description="Tell us where you work.">
				<N8nFormField v-slot="{ controlProps }" label="Company">
					<N8nInput v-model="company" v-bind="controlProps" autocomplete="organization" />
				</N8nFormField>
				<N8nFormField v-slot="{ controlProps }" label="Team">
					<N8nSelect2
						v-model="role"
						v-bind="controlProps"
						size="large"
						:items="roles"
						placeholder="Select a team"
					/>
				</N8nFormField>
			</N8nFormSection>
		</N8nForm>
		<div :class="$style.footer">
			<N8nButton variant="outline" label="Cancel" />
			<N8nButton type="submit" label="Save profile" />
		</div>
	</form>
</template>

<style module lang="scss">
.form {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
	max-width: 32rem;
}

.fullRow {
	grid-column: 1 / -1;
}

.footer {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
	padding-top: var(--spacing--sm);
	border-top: var(--border);
}
</style>
