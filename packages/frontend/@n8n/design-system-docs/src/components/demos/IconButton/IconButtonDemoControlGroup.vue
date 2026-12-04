<script setup lang="ts">
import {
  N8nButtonList,
  N8nIconButton,
  N8nText,
  N8nTooltip,
} from "@n8n/design-system";
import { ref } from "vue";

const zoom = ref(100);

/** Changes the zoom level within a fixed range. */
function setZoom(value: number) {
  zoom.value = Math.min(200, Math.max(25, value));
}
</script>

<template>
  <div class="demo">
    <N8nButtonList
      variant="toolbar"
      role="group"
      aria-label="Canvas controls"
      :class="$style.toolbar"
    >
      <N8nTooltip content="Zoom to fit">
        <N8nIconButton
          icon="corners"
          variant="ghost"
          aria-label="Zoom to fit"
          @click="setZoom(100)"
        />
      </N8nTooltip>
      <N8nTooltip content="Zoom in">
        <N8nIconButton
          icon="zoom-in"
          variant="ghost"
          aria-label="Zoom in"
          :disabled="zoom >= 200"
          @click="setZoom(zoom + 25)"
        />
      </N8nTooltip>
      <N8nTooltip content="Zoom out">
        <N8nIconButton
          icon="zoom-out"
          variant="ghost"
          aria-label="Zoom out"
          :disabled="zoom <= 25"
          @click="setZoom(zoom - 25)"
        />
      </N8nTooltip>
      <N8nTooltip content="Tidy up">
        <N8nIconButton icon="broom" variant="ghost" aria-label="Tidy up" />
      </N8nTooltip>
    </N8nButtonList>
  </div>
</template>

<style module>
.demo {
  display: flex;
  align-items: center;
  gap: var(--spacing--sm);
}
.toolbar {
  border-radius: var(--radius--full);
  border: var(--border);
  border-color: var(--border-color--subtle);
  background-color: var(--background--surface);
  background-clip: padding-box;
}
</style>
