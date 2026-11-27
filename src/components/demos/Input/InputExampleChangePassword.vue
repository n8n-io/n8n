<script setup lang="ts">
import { computed, ref } from 'vue';
import { N8nInput, N8nInputLabel, N8nText } from '@n8n/design-system';

const MAX_LENGTH = 64;

const newPassword = ref('');

const isTooLong = computed(function checkLength() {
  return newPassword.value.length > MAX_LENGTH;
});

const describedBy = computed(function getDescribedBy() {
  return isTooLong.value
    ? 'example-password-requirements example-password-too-long'
    : 'example-password-requirements';
});
</script>

<template>
  <div :class="$style.field">
    <N8nInputLabel input-name="example-password-new" label="New password">
      <N8nInput
        id="example-password-new"
        v-model="newPassword"
        type="password"
        name="new-password"
        autocomplete="new-password"
        size="medium"
        :aria-invalid="isTooLong"
        :aria-describedby="describedBy"
      />
    </N8nInputLabel>
    <N8nText id="example-password-requirements" size="small" color="text-light">
      8 to 64 characters, with at least one number and one uppercase letter.
    </N8nText>
    <N8nText v-if="isTooLong" id="example-password-too-long" size="small" color="danger">
      The password is too long.
    </N8nText>
  </div>
</template>

<style module lang="scss">
.field {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--3xs);
  width: 320px;
}
</style>
