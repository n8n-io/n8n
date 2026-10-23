<script setup lang="ts">
import { ref } from 'vue';
import { N8nCheckbox } from '@n8n/design-system';

const notify = ref(false);
</script>

<template>
  <N8nCheckbox v-model="notify" label="Send an email when the workflow fails" />
</template>
