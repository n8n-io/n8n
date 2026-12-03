<script setup lang="ts">
import type { Provenance } from '@n8n/connectors-manifest';
import type { BadgeVariant, IconName } from '@n8n/design-system';
import { N8nBadge } from '@n8n/design-system';
import { computed } from 'vue';

import type { MessageKey } from '@/i18n';
import { t } from '@/i18n';

export type ProvenanceKind = 'source' | 'added' | 'replaced' | 'patched' | 'removed' | 'hidden';

const props = withDefaults(
	defineProps<{ kind: ProvenanceKind; by: Provenance; size?: 'xsmall' | 'small' }>(),
	{ size: 'small' },
);

const styles: Record<ProvenanceKind, { variant: BadgeVariant; icon: IconName; label: MessageKey }> =
	{
		source: { variant: 'outline', icon: 'database', label: 'provenance.source' },
		added: { variant: 'success', icon: 'plus', label: 'provenance.added' },
		replaced: { variant: 'warning', icon: 'pencil', label: 'provenance.replaced' },
		patched: { variant: 'info', icon: 'layers', label: 'provenance.patched' },
		removed: { variant: 'danger', icon: 'eye-off', label: 'provenance.removed' },
		hidden: { variant: 'danger', icon: 'eye-off', label: 'provenance.hidden' },
	};

const style = computed(() => styles[props.kind]);
</script>

<template>
	<N8nBadge
		:variant="style.variant"
		:leading-icon="style.icon"
		:size="size"
		:title="by.endpointId"
		data-test-id="provenance-badge"
	>
		{{ t(style.label, { name: by.endpointName }) }}
	</N8nBadge>
</template>
