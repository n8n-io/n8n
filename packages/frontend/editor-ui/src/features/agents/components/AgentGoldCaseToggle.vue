<script setup lang="ts">
/**
 * The toggle that marks a session as a gold case: an icon button for a row of the Sessions list
 * (`icon`) and a labelled button for the header of a session (`pill`). A click on a gold case
 * removes it. A click on any other state makes the session a gold case. The parent owns the state
 * and the request.
 */
import { N8nButton, N8nIconButton, N8nTooltip } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed } from 'vue';

import type { GoldCaseUiState } from '@/features/agents/agentGoldCases.store';

const props = withDefaults(
	defineProps<{
		state: GoldCaseUiState;
		variant: 'icon' | 'pill';
		disabled?: boolean;
	}>(),
	{ disabled: false },
);

const emit = defineEmits<{ toggle: [] }>();

const i18n = useI18n();

const PILL_KEYS = {
	gold: 'agentSessions.goldCase.pill.gold',
	rejected: 'agentSessions.goldCase.pill.rejected',
	empty: 'agentSessions.goldCase.pill.empty',
} as const satisfies Record<GoldCaseUiState, BaseTextKey>;

// Names what a click does, not what the state is.
const ARIA_KEYS = {
	gold: 'agentSessions.goldCase.aria.gold',
	rejected: 'agentSessions.goldCase.aria.rejected',
	empty: 'agentSessions.goldCase.aria.empty',
} as const satisfies Record<GoldCaseUiState, BaseTextKey>;

const TOOLTIP_TITLE_KEYS = {
	gold: 'agentSessions.goldCase.tooltip.gold.title',
	rejected: 'agentSessions.goldCase.tooltip.rejected.title',
	empty: 'agentSessions.goldCase.tooltip.empty.title',
} as const satisfies Record<GoldCaseUiState, BaseTextKey>;

const TOOLTIP_BODY_KEYS = {
	gold: 'agentSessions.goldCase.tooltip.gold.body',
	rejected: 'agentSessions.goldCase.tooltip.rejected.body',
	empty: 'agentSessions.goldCase.tooltip.empty.body',
} as const satisfies Record<GoldCaseUiState, BaseTextKey>;

const isGold = computed(() => props.state === 'gold');
// The filled star is the gold case. Favorites use the same on and off pair.
const icon = computed(() => (isGold.value ? 'star-filled' : 'star'));
// The pill names what a click does after its visible text, so voice control can use the text.
const PILL_ARIA_KEYS = {
	gold: 'agentSessions.goldCase.pillAria.gold',
	rejected: 'agentSessions.goldCase.pillAria.rejected',
	empty: 'agentSessions.goldCase.aria.empty',
} as const satisfies Record<GoldCaseUiState, BaseTextKey>;

const ariaLabel = computed(() => i18n.baseText(ARIA_KEYS[props.state]));
const pillAriaLabel = computed(() => i18n.baseText(PILL_ARIA_KEYS[props.state]));
</script>

<template>
	<N8nTooltip placement="bottom">
		<N8nIconButton
			v-if="props.variant === 'icon'"
			variant="ghost"
			size="small"
			:icon="icon"
			:class="{ [$style.subtle]: !isGold }"
			:disabled="props.disabled"
			:aria-label="ariaLabel"
			:aria-pressed="isGold"
			:data-state="props.state"
			data-test-id="agent-gold-case-toggle"
			@click.stop="emit('toggle')"
		/>
		<N8nButton
			v-else
			variant="outline"
			size="medium"
			:icon="icon"
			:disabled="props.disabled"
			:aria-label="pillAriaLabel"
			:aria-pressed="isGold"
			:data-state="props.state"
			data-test-id="agent-gold-case-toggle"
			@click.stop="emit('toggle')"
		>
			{{ i18n.baseText(PILL_KEYS[props.state]) }}
		</N8nButton>
		<template #content>
			<div :class="$style.tooltip">
				<span :class="$style.tooltipTitle">
					{{ i18n.baseText(TOOLTIP_TITLE_KEYS[props.state]) }}
				</span>
				<span>{{ i18n.baseText(TOOLTIP_BODY_KEYS[props.state]) }}</span>
			</div>
		</template>
	</N8nTooltip>
</template>

<style module lang="scss">
// An unmarked star stays quiet in the row, as the other row metadata does.
.subtle {
	--button--color: var(--text-color--subtler);
}

.tooltip {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	max-width: 18rem;
}

.tooltipTitle {
	font-weight: var(--font-weight--medium);
}
</style>
