<script setup lang="ts">
import { ref } from "vue";
import { N8nIcon, N8nInput, N8nInputLabel } from "@n8n/design-system";

const url = ref("https://acme.app.n8n.cloud");
</script>

<template>
  <N8nInputLabel
    :class="$style.field"
    input-name="addons-demo"
    label="Webhook URL"
  >
    <N8nInput id="addons-demo" v-model="url">
      <template #prefix>
        <N8nIcon icon="globe" />
      </template>
      <template #suffix>
        <N8nIcon icon="link" />
      </template>
    </N8nInput>
  </N8nInputLabel>
</template>

<style module lang="scss">
.field {
  width: 360px;
}
</style>
