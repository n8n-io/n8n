<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  N8nButton,
  N8nDialog,
  N8nDialogBody,
  N8nDialogFooter,
  N8nDialogHeader,
  N8nDialogTitle,
  N8nIconButton,
  N8nInput,
  N8nText,
} from '@n8n/design-system';

const open = ref(false);
const selected = ref<string | null>(null);
const token = ref('');

const channels = ['Slack', 'Telegram', 'Discord'];

const title = computed(() => selected.value ?? 'Add channel');

/** Returns to the first page each time the dialog opens. */
watch(open, (isOpen) => {
  if (isOpen) selected.value = null;
});

/** Goes back to the list page. */
function goBack() {
  selected.value = null;
  token.value = '';
}
</script>

<template>
  <N8nButton label="Add channel" @click="open = true" />
  <N8nDialog v-model:open="open" size="medium">
    <N8nDialogHeader>
      <div :class="$style.title">
        <N8nIconButton
          v-if="selected"
          icon="arrow-left"
          variant="ghost"
          size="small"
          aria-label="Back"
          @click="goBack"
        />
        <N8nDialogTitle>{{ title }}</N8nDialogTitle>
      </div>
    </N8nDialogHeader>
    <N8nDialogBody>
      <ul v-if="!selected" :class="$style.list">
        <li v-for="channel in channels" :key="channel" :class="$style.row">
          <N8nText>{{ channel }}</N8nText>
          <N8nButton variant="outline" size="small" label="Connect" @click="selected = channel" />
        </li>
      </ul>
      <N8nInput v-else v-model="token" placeholder="Bot token" />
    </N8nDialogBody>
    <N8nDialogFooter v-if="selected">
      <N8nButton variant="outline" label="Cancel" @click="open = false" />
      <N8nButton label="Save" :disabled="!token" @click="open = false" />
    </N8nDialogFooter>
  </N8nDialog>
</template>

<style module lang="scss">
.title {
  display: flex;
  align-items: center;
  gap: var(--spacing--2xs);
}

.list {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  list-style: none;
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-block: var(--spacing--xs);
}
</style>
