<script setup lang="ts">
import { ref } from 'vue';
import { N8nSwitch } from '@n8n/design-system';

const enabled = ref(false);
</script>

<template>
  <N8nSwitch v-model="enabled" label="Send email on failure" />
</template>
