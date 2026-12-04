<script setup lang="ts">
import { ref } from 'vue';
import { N8nInput } from '@n8n/design-system';

const name = ref('Daily report');
</script>

<template>
  <div>
    <label for="workflow-name-demo">Workflow name</label>
    <N8nInput id="workflow-name-demo" v-model="name" placeholder="Enter a workflow name" />
  </div>
</template>
