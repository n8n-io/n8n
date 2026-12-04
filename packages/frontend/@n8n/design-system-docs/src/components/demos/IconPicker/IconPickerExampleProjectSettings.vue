<script setup lang="ts">
import { ref } from 'vue';
import { N8nIconPicker, N8nInput, N8nText, type IconOrEmoji } from '@n8n/design-system';

const icon = ref<IconOrEmoji>({ type: 'icon', value: 'layers', color: '--node--icon--color--blue' });
const name = ref('Customer onboarding');
const description = ref('Workflows that welcome new customers and sync them to the CRM.');
</script>

<template>
  <form :class="$style.form" @submit.prevent>
    <fieldset :class="$style.fieldset">
      <N8nText tag="label" for="ip-project-name" size="small" bold>Project name</N8nText>
      <div :class="$style.row">
        <N8nIconPicker v-model="icon" button-tooltip="Select a project icon" show-color-picker />
        <N8nInput id="ip-project-name" v-model="name" :class="$style.input" />
      </div>
    </fieldset>
    <fieldset :class="$style.fieldset">
      <N8nText tag="label" for="ip-project-description" size="small" bold>Description</N8nText>
      <N8nInput id="ip-project-description" v-model="description" type="textarea" :rows="3" />
    </fieldset>
  </form>
</template>

<style module lang="scss">
.form {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--md);
  width: 100%;
  max-width: 420px;
}

.fieldset {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--3xs);
  margin: 0;
  padding: 0;
  border: 0;
}

.row {
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
}

.input {
  flex: 1;
}
</style>
