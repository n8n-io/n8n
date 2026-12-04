<script setup lang="ts">
import { computed, ref } from 'vue';
import { N8nInput, N8nInputLabel, N8nText } from '@n8n/design-system';

const email = ref('nathan@n8n');

const isInvalid = computed(function checkEmail() {
  return !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value);
});
</script>

<template>
  <div :class="$style.stack">
    <N8nInputLabel input-name="states-demo-disabled" label="Disabled">
      <N8nInput id="states-demo-disabled" model-value="Daily report" disabled />
    </N8nInputLabel>
    <N8nInputLabel input-name="states-demo-readonly" label="Read-only">
      <N8nInput id="states-demo-readonly" model-value="wf_8d2kLq91" readonly />
    </N8nInputLabel>
    <N8nInputLabel input-name="states-demo-invalid" label="Email">
      <N8nInput
        id="states-demo-invalid"
        v-model="email"
        type="email"
        :aria-invalid="isInvalid"
        :aria-describedby="isInvalid ? 'states-demo-error' : undefined"
      />
      <N8nText v-if="isInvalid" id="states-demo-error" size="small" color="danger">
        Enter a valid email address.
      </N8nText>
    </N8nInputLabel>
  </div>
</template>

<style module lang="scss">
.stack {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--md);
  width: 280px;
}
</style>
