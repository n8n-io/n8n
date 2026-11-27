<script setup lang="ts">
import { ref } from 'vue';
import { N8nSelect2, N8nText } from '@n8n/design-system';

const NONE = 'none';

const scope = ref('');
const credential = ref(NONE);

const scopeItems = [
  { label: 'Everyone on this instance', value: 'instance', icon: 'globe' as const },
  { label: 'Marketing', value: 'project:marketing', icon: 'layers' as const },
  { label: 'Sales ops', value: 'project:sales', icon: 'layers' as const },
];

const credentialItems = [
  { label: 'No credential selected', value: NONE },
  { type: 'separator' as const },
  { label: 'GitHub account (team)', value: 'cred-1' },
  { label: 'GitHub account (personal)', value: 'cred-2' },
];
</script>

<template>
  <div :class="$style.dialog">
    <N8nText tag="h3" bold size="large">Move skill source</N8nText>
    <div :class="$style.field">
      <N8nText id="move-scope-label" tag="label" bold>Who can use these skills</N8nText>
      <N8nSelect2
        id="move-scope-select"
        v-model="scope"
        aria-labelledby="move-scope-label"
        :items="scopeItems"
        placeholder="Select a destination"
        size="large"
      />
    </div>
    <div v-if="scope" :class="$style.field">
      <N8nText id="move-credential-label" tag="label" bold>GitHub credential</N8nText>
      <N8nSelect2
        id="move-credential-select"
        v-model="credential"
        aria-labelledby="move-credential-label"
        :items="credentialItems"
        size="large"
      />
    </div>
  </div>
</template>

<style module lang="scss">
.dialog {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--md);
  width: 100%;
  max-width: 420px;
  padding: var(--spacing--lg);
  border: var(--border);
  border-radius: var(--radius--lg);
  background-color: var(--color--background--light-3);
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--3xs);
}
</style>
