<script setup lang="ts">
import { N8nCallout, N8nIconButton } from "@n8n/design-system";
import { ref } from "vue";

const visible = ref(true);

/** Shows the callout again after it was dismissed. */
function reset() {
  visible.value = true;
}
</script>

<template>
  <N8nCallout v-if="visible" theme="info" :class="$style.callout">
    Publish makes the migrated version live. It is a separate step.
    <template #trailingContent>
      <N8nIconButton
        icon="x"
        variant="ghost"
        size="xsmall"
        icon-size="medium"
        aria-label="Dismiss"
        :class="$style.dismiss"
        @click="visible = false"
      />
    </template>
  </N8nCallout>
  <N8nIconButton
    v-else
    icon="refresh-cw"
    variant="outline"
    aria-label="Show callout again"
    @click="reset"
  />
</template>

<style module lang="scss">
.callout {
  width: 100%;
  max-width: 420px;
}

/** Matches the dismiss icon to the info callout icon. */
.callout .dismiss {
  --button--color: var(--callout--icon-color--info);
}
</style>
