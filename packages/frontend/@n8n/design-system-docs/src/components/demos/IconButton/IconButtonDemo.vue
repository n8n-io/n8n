<script setup lang="ts">
import { N8nIconButton, N8nTooltip } from "@n8n/design-system";
import { ref } from "vue";

const lastAction = ref("Choose an action.");
</script>

<template>
  <div class="demo">
    <div class="actions" role="group" aria-label="Workflow actions">
      <N8nTooltip content="Edit workflow">
        <N8nIconButton
          icon="pencil"
          variant="ghost"
          aria-label="Edit workflow"
          @click="lastAction = 'Edit workflow selected.'"
        />
      </N8nTooltip>
      <N8nTooltip content="Open settings">
        <N8nIconButton
          icon="settings"
          variant="outline"
          aria-label="Open settings"
          @click="lastAction = 'Open settings selected.'"
        />
      </N8nTooltip>
      <N8nTooltip content="More actions">
        <N8nIconButton
          icon="ellipsis"
          variant="ghost"
          aria-label="More actions"
          @click="
            lastAction =
              'More actions selected. In a product, open an action menu here.'
          "
        />
      </N8nTooltip>
    </div>
  </div>
</template>

<style scoped>
.demo {
  display: grid;
  gap: var(--spacing--sm);
}
.actions {
  display: flex;
  gap: var(--spacing--xs);
}
</style>
