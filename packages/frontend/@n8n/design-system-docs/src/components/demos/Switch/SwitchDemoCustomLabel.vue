<script setup lang="ts">
import { ref } from 'vue';
import { N8nLink, N8nSwitch2 } from '@n8n/design-system';

const allowSharing = ref(true);
</script>

<template>
  <N8nSwitch2 id="switch-custom-label-sharing" v-model="allowSharing">
    <template #label>
      <span>
        Allow sharing from personal spaces.
        <N8nLink href="https://docs.n8n.io/" new-window size="small">Learn more</N8nLink>
      </span>
    </template>
  </N8nSwitch2>
</template>
