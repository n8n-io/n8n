<script setup lang="ts">
import { ref } from "vue";
import { N8nCard, N8nInput, N8nRadioGroup, N8nRadioGroupItem, N8nText } from "@n8n/design-system";

const operation = ref("transfer");
const folder = ref("");
</script>

<template>
  <N8nCard :class="$style.panel">
    <div :class="$style.content">
      <N8nText id="radio-example-folder" color="text-base">
        This folder contains 3 workflows and 1 subfolder.
      </N8nText>
      <N8nRadioGroup v-model="operation" aria-labelledby="radio-example-folder">
        <N8nRadioGroupItem
          id="radio-folder-transfer"
          value="transfer"
          label="Transfer workflows and subfolders to another folder inside 'My project'"
        >
          <template #content>
            <div v-if="operation === 'transfer'" :class="$style.field">
              <label for="radio-example-target">Folder to transfer to</label>
              <N8nInput id="radio-example-target" v-model="folder" placeholder="Select a folder" />
            </div>
          </template>
        </N8nRadioGroupItem>
        <N8nRadioGroupItem id="radio-folder-delete" value="delete" label="Archive all workflows and delete subfolders" />
      </N8nRadioGroup>
    </div>
  </N8nCard>
</template>

<style module lang="scss">
.panel {
  --card--padding: var(--spacing--sm);
  max-width: 420px;
}

.content {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
  width: 100%;
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--4xs);
  padding-top: var(--spacing--2xs);
}
</style>
