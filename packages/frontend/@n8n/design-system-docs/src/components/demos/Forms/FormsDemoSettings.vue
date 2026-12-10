<script setup lang="ts">
import { ref } from 'vue';
import { N8nForm, N8nFormField, N8nFormSection, N8nSwitch } from '@n8n/design-system';

const saveManual = ref(true);
const saveProduction = ref(false);
</script>

<template>
	<N8nForm :class="$style.form">
		<N8nFormSection title="Execution data">
			<N8nFormField
				v-slot="{ controlProps }"
				label="Save manual executions"
				hint="Keep data from executions that you start in the editor."
				orientation="horizontal"
			>
				<N8nSwitch v-model="saveManual" v-bind="controlProps" size="large" />
			</N8nFormField>
			<N8nFormField
				v-slot="{ controlProps }"
				label="Save production executions"
				hint="Keep data from executions that production triggers start."
				orientation="horizontal"
			>
				<N8nSwitch v-model="saveProduction" v-bind="controlProps" size="large" />
			</N8nFormField>
		</N8nFormSection>
	</N8nForm>
</template>

<style module lang="scss">
.form {
	width: 100%;
}
</style>
