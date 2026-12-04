<script setup lang="ts">
import { ref } from 'vue';
import { N8nButton, N8nInput, N8nInputLabel, N8nSelect2, N8nText } from '@n8n/design-system';

const firstName = ref('');
const lastName = ref('');
const email = ref('');
const company = ref('');
const role = ref('');
const roles = [
  { label: 'Engineering', value: 'engineering' },
  { label: 'Operations', value: 'operations' },
  { label: 'Sales', value: 'sales' },
];
</script>

<template>
  <form :class="$style.form" @submit.prevent>
    <section :class="$style.section" aria-labelledby="forms-long-personal">
      <N8nText id="forms-long-personal" tag="h3" bold>Personal details</N8nText>
      <div :class="$style.row">
        <N8nInputLabel label="First name" input-name="forms-long-first" required>
          <N8nInput id="forms-long-first" v-model="firstName" autocomplete="given-name" required />
        </N8nInputLabel>
        <N8nInputLabel label="Last name" input-name="forms-long-last" required>
          <N8nInput id="forms-long-last" v-model="lastName" autocomplete="family-name" required />
        </N8nInputLabel>
      </div>
      <N8nInputLabel label="Email" input-name="forms-long-email" required>
        <N8nInput id="forms-long-email" v-model="email" type="email" autocomplete="email" required />
      </N8nInputLabel>
    </section>
    <section :class="$style.section" aria-labelledby="forms-long-work">
      <N8nText id="forms-long-work" tag="h3" bold>Work</N8nText>
      <N8nInputLabel label="Company" input-name="forms-long-company">
        <N8nInput id="forms-long-company" v-model="company" />
      </N8nInputLabel>
      <N8nInputLabel label="Team" input-name="forms-long-role">
        <N8nSelect2 id="forms-long-role" size="large" v-model="role" :items="roles" placeholder="Select a team" />
      </N8nInputLabel>
    </section>
    <div :class="$style.footer">
      <N8nButton variant="outline" label="Cancel" />
      <N8nButton type="submit" label="Save profile" />
    </div>
  </form>
</template>

<style module lang="scss">
.form {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--lg);
  width: 100%;
  max-width: 32rem;
}

.section {
  display: flex;
  flex-direction: column;
  gap: var(--spacing--sm);
}

.row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--spacing--sm);
}

.footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--spacing--2xs);
  padding-top: var(--spacing--sm);
  border-top: var(--border);
}
</style>
