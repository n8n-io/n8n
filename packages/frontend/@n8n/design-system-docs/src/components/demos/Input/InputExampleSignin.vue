<script setup lang="ts">
import { ref } from "vue";
import {
  N8nCard,
  N8nButton,
  N8nInput,
  N8nInputLabel,
} from "@n8n/design-system";

const email = ref("");
const password = ref("");
</script>

<template>
  <N8nCard :class="$style.form">
    <form @submit.prevent>
      <N8nInputLabel input-name="example-signin-email" label="Email" required>
        <N8nInput
          id="example-signin-email"
          v-model="email"
          type="email"
          name="email"
          autocomplete="email"
          placeholder="name@company.com"
          size="medium"
          required
        />
      </N8nInputLabel>
      <N8nInputLabel
        input-name="example-signin-password"
        label="Password"
        required
      >
        <N8nInput
          id="example-signin-password"
          v-model="password"
          type="password"
          name="password"
          autocomplete="current-password"
          size="medium"
          required
        />
      </N8nInputLabel>
      <N8nButton type="submit" label="Sign in" size="medium" variant="brand" />
    </form>
  </N8nCard>
</template>

<style module lang="scss">
.form {
  max-width: 320px;
  margin: 0 auto;

  form {
    min-width: 0;
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    gap: var(--spacing--sm);

    > * {
      width: 100%;
      min-width: 0;
    }
  }
}
</style>
