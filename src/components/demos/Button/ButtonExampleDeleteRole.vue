<script setup lang="ts">
import { N8nButton, N8nCard, N8nText } from "@n8n/design-system";
</script>

<template>
  <N8nCard class="card">
    <template #header>
      <N8nText tag="h3" step="md" bold>Delete role "Auditor"?</N8nText>
    </template>
    <N8nText tag="p" step="sm" color="text-light">
      3 users have this role. They will move to the role you select.
      You cannot undo this action.
    </N8nText>
    <template #footer>
      <div class="footer">
        <N8nButton variant="outline" label="Cancel" />
        <N8nButton variant="destructive" label="Delete and reassign" />
      </div>
    </template>
  </N8nCard>
</template>

<style scoped>
.card {
  --card--padding: var(--spacing--md);
  max-width: 420px;
  margin: 0 auto;
}

.footer {
  padding-top: var(--spacing--sm);
  display: flex;
  justify-content: flex-end;
  gap: var(--spacing--2xs);
  width: 100%;
}
</style>
