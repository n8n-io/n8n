<script setup lang="ts">
import { ref } from 'vue';
import { N8nSelect2, N8nText } from '@n8n/design-system';

const timezone = ref('');
const executionOrder = ref('v1');

const timezoneItems = [
  { label: 'UTC', value: 'UTC' },
  { label: 'Europe/Berlin', value: 'Europe/Berlin' },
  { label: 'America/New_York', value: 'America/New_York' },
  { label: 'Asia/Tokyo', value: 'Asia/Tokyo' },
];

const executionOrderItems = [
  { label: 'v1 (recommended)', value: 'v1' },
  { label: 'v0 (legacy)', value: 'v0' },
];
</script>

<template>
  <div :class="$style.form">
    <div :class="$style.field">
      <N8nText id="timezone-label" tag="label" bold size="small">Timezone</N8nText>
      <N8nSelect2
        id="timezone-select"
        v-model="timezone"
        aria-labelledby="timezone-label"
        :items="timezoneItems"
        placeholder="Select a timezone"
        size="medium"
      />
    </div>
    <div :class="$style.row">
      <N8nText size="small">Execution order</N8nText>
      <N8nSelect2
        v-model="executionOrder"
        aria-label="Execution order"
        :items="executionOrderItems"
        size="medium"
      />
    </div>
  </div>
</template>

<style module lang="scss">
.form {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--lg);
  width: 100%;
  max-width: 360px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--3xs);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing--sm);
}
</style>
