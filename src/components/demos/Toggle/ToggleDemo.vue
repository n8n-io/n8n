<script setup lang="ts">
import { ref } from 'vue';
import { N8nToggle } from '@n8n/design-system';

const pinned = ref(false);
</script>

<template>
  <N8nToggle v-model="pinned" label="Pin workflow" icon="pin" />
</template>
