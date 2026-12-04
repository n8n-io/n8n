<script setup lang="ts">
import { ref } from "vue";
import { N8nCheckbox } from "@n8n/design-system";

const saveData = ref(true);
const accepted = ref(false);
</script>

<template>
  <div :class="$style.stack">
    <N8nCheckbox id="checkbox-label-save-data" v-model="saveData" label="Save execution progress" />
    <N8nCheckbox id="checkbox-label-accepted" v-model="accepted">
      <template #label>
        I accept the <strong>terms of use</strong>.
      </template>
    </N8nCheckbox>
  </div>
</template>

<style module lang="scss">
.stack {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--xs);
}
</style>
