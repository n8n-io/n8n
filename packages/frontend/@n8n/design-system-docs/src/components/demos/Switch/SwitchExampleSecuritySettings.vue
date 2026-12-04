<script setup lang="ts">
import { ref } from 'vue';
import {
  N8nBadge,
  N8nSettingsRow,
  N8nSettingsRowGroup,
  N8nSwitch2,
  N8nText,
  N8nTooltip,
} from '@n8n/design-system';

const personalSpaceSharing = ref(true);
</script>

<template>
  <N8nSettingsRowGroup :class="$style.group">
    <N8nSettingsRow>
      <template #info>
        <N8nText bold>
          Enforce two-factor authentication
          <N8nBadge :class="$style.badge">Upgrade</N8nBadge>
        </N8nText>
        <N8nText size="small" color="text-light">
          Require all users to set up 2FA before they can sign in.
        </N8nText>
      </template>
      <template #action>
        <N8nTooltip content="Upgrade to the Enterprise plan to use this feature." placement="top">
          <N8nSwitch2
            :model-value="false"
            size="large"
            disabled
            aria-label="Enforce two-factor authentication"
          />
        </N8nTooltip>
      </template>
    </N8nSettingsRow>
    <N8nSettingsRow>
      <template #info>
        <N8nText bold>Sharing from personal spaces</N8nText>
        <N8nText size="small" color="text-light">
          Let users share workflows and credentials from their personal space.
        </N8nText>
      </template>
      <template #action>
        <N8nSwitch2
          v-model="personalSpaceSharing"
          size="large"
          aria-label="Sharing from personal spaces"
        />
      </template>
    </N8nSettingsRow>
  </N8nSettingsRowGroup>
</template>

<style module lang="scss">
.group {
  width: 100%;
}

.badge {
  margin-left: var(--spacing--4xs);
}
</style>
