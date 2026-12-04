<script setup lang="ts">
import { ref } from "vue";
import { N8nRadioGroup, N8nRadioGroupItem } from "@n8n/design-system";

const mode = ref("all");
</script>

<template>
  <N8nRadioGroup v-model="mode" aria-label="API key scopes">
    <N8nRadioGroupItem id="radio-demo-all" value="all" label="All" />
    <N8nRadioGroupItem id="radio-demo-readOnly" value="readOnly" label="Read only" />
    <N8nRadioGroupItem id="radio-demo-custom" value="custom" label="Custom" />
  </N8nRadioGroup>
</template>
