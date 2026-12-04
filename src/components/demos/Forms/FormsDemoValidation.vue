<script setup lang="ts">
import { computed, ref } from 'vue';
import { N8nButton, N8nInput, N8nInputLabel, N8nText } from '@n8n/design-system';

const name = ref('');
const url = ref('');
const submitted = ref(false);

const nameError = computed(() => (submitted.value && !name.value.trim() ? 'Enter a name' : ''));
const urlError = computed(() =>
  submitted.value && !url.value.startsWith('https://')
    ? 'Enter a URL that starts with https://'
    : '',
);

/** Shows errors and moves the focus to the first field that has an error. */
function onSubmit() {
  submitted.value = true;
  const firstError = nameError.value ? 'forms-validation-name' : urlError.value ? 'forms-validation-url' : '';
  if (firstError) {
    document.getElementById(firstError)?.focus();
    return;
  }
  submitted.value = false;
  name.value = '';
  url.value = '';
}
</script>

<template>
  <form :class="$style.form" novalidate @submit.prevent="onSubmit">
    <N8nInputLabel label="Name" input-name="forms-validation-name" required>
      <N8nInput
        id="forms-validation-name"
        v-model="name"
        required
        :aria-invalid="!!nameError"
        :aria-describedby="nameError ? 'forms-validation-name-error' : undefined"
      />
      <N8nText
        v-if="nameError"
        id="forms-validation-name-error"
        tag="p"
        size="small"
        color="danger"
        :class="$style.error"
      >
        {{ nameError }}
      </N8nText>
    </N8nInputLabel>
    <N8nInputLabel label="Webhook URL" input-name="forms-validation-url" required>
      <N8nInput
        id="forms-validation-url"
        v-model="url"
        type="url"
        required
        :aria-invalid="!!urlError"
        :aria-describedby="urlError ? 'forms-validation-url-error' : undefined"
      />
      <N8nText
        v-if="urlError"
        id="forms-validation-url-error"
        tag="p"
        size="small"
        color="danger"
        :class="$style.error"
      >
        {{ urlError }}
      </N8nText>
    </N8nInputLabel>
    <div>
      <N8nButton type="submit" label="Save webhook" />
    </div>
  </form>
</template>

<style module lang="scss">
.form {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
  width: 100%;
  max-width: 28rem;
}

.error {
  margin-top: var(--spacing--4xs);
}
</style>
