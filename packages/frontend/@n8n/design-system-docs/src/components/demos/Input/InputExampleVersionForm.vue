<script setup lang="ts">
import { ref } from "vue";
import { N8nCard, N8nInput, N8nInputLabel, N8nText } from "@n8n/design-system";

const NAME_MAX_LENGTH = 128;
const DESCRIPTION_MAX_LENGTH = 2000;

const versionName = ref("Version 4");
const description = ref("");
</script>

<template>
  <N8nCard :class="$style.form">
    <N8nInputLabel
      input-name="example-version-name"
      label="Version name"
      required
    >
      <N8nInput
        id="example-version-name"
        v-model="versionName"
        :maxlength="NAME_MAX_LENGTH"
        @keydown.enter.prevent
      />
      <N8nText :class="$style.count" size="small" color="text-light">
        {{ versionName.length }} / {{ NAME_MAX_LENGTH }}
      </N8nText>
    </N8nInputLabel>
    <N8nInputLabel
      input-name="example-version-description"
      label="Describe the changes (optional)"
    >
      <N8nInput
        id="example-version-description"
        v-model="description"
        type="textarea"
        :rows="4"
        :maxlength="DESCRIPTION_MAX_LENGTH"
      />
      <N8nText :class="$style.count" size="small" color="text-light">
        {{ description.length }} / {{ DESCRIPTION_MAX_LENGTH }}
      </N8nText>
    </N8nInputLabel>
  </N8nCard>
</template>

<style module lang="scss">
.form {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--md);
  width: 360px;
}

.count {
  display: block;
  margin-top: var(--spacing--4xs);
  text-align: right;
}
</style>
