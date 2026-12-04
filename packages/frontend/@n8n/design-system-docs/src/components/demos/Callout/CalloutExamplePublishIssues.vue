<script setup lang="ts">
import { N8nCallout, N8nLink } from "@n8n/design-system";
</script>

<template>
  <N8nCallout theme="danger" icon="status-error" :class="$style.callout">
    2 nodes have issues, fix them before publishing.
    <ul :class="$style.nodeLinks">
      <li><N8nLink size="small">HTTP Request</N8nLink></li>
      <li><N8nLink size="small">Send email</N8nLink></li>
    </ul>
  </N8nCallout>
</template>

<style module lang="scss">
.callout {
  width: 100%;
  max-width: 420px;
}

.nodeLinks {
  margin: var(--spacing--4xs) 0 0;
  padding-left: var(--spacing--sm);
}
</style>
