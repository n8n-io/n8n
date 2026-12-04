<script setup lang="ts">
import { ref } from 'vue';
import { N8nTagsInput2 } from '@n8n/design-system';

const tags = ref(['workflow', 'production']);
</script>

<template>
  <N8nTagsInput2 v-model="tags" placeholder="Add tags..." aria-label="Workflow tags" />
</template>
