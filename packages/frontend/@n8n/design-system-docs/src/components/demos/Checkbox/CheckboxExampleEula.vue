<script setup lang="ts">
import { ref } from "vue";
import { N8nButton, N8nCard, N8nCheckbox, N8nText } from "@n8n/design-system";

const accepted = ref(false);
</script>

<template>
  <N8nCard :class="$style.panel">
    <div :class="$style.content">
      <N8nText tag="h3" size="large" bold>License agreement</N8nText>
      <N8nText size="small"
        >To activate this license, accept the End User License
        Agreement.</N8nText
      >
      <N8nCheckbox id="checkbox-eula-accepted" v-model="accepted">
        <template #label>
          <span>
            I accept the
            <a
              href="https://n8n.io/legal/"
              target="_blank"
              rel="noopener noreferrer"
              >End User License Agreement</a
            >.
          </span>
        </template>
      </N8nCheckbox>
      <div :class="$style.footer">
        <N8nButton variant="outline">Cancel</N8nButton>
        <N8nButton variant="solid" :disabled="!accepted"
          >Accept and activate</N8nButton
        >
      </div>
    </div>
  </N8nCard>
</template>

<style module lang="scss">
.panel {
  --card--padding: var(--spacing--md);
  max-width: 420px;
}

.content {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
  width: 100%;
}

.footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--spacing--xs);
}
</style>
