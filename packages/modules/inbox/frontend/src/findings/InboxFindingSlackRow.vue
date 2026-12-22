<script setup lang="ts">
/**
 * DESIGN PREVIEW ONLY. "Get fixes like this in Slack": one quiet row at the bottom of an item. The
 * dropdown picks the scope and saves a rule in this browser. Nothing is sent to Slack.
 */
import { N8nButton, N8nIcon, N8nSelect2, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import type { InboxFinding, SlackRuleKind, SlackRuleScope } from './inboxFindings';
import { useNotificationPreferences } from './useNotificationPreferences';

const props = defineProps<{ finding: InboxFinding; kind: SlackRuleKind }>();
const i18n = useI18n();
const { preferences, ruleOf, setRule } = useNotificationPreferences();

const rule = computed(() => ruleOf(props.finding));
/** No rule yet: the type-wide option shows, and a pick saves it. */
const scope = computed<SlackRuleScope>(() => rule.value?.scope ?? 'all');

const items = computed(() => {
	const source = props.finding.source;
	const options: Array<{ value: SlackRuleScope; label: string }> = [];
	if (source) {
		options.push({
			value: 'source',
			label: i18n.baseText(`inbox.findings.slack.scope.source.${source.type}`),
		});
	}
	if (props.finding.projectName) {
		options.push({
			value: 'project',
			label: i18n.baseText(`inbox.findings.slack.scope.project.${props.kind}`, {
				interpolate: { project: props.finding.projectName },
			}),
		});
	}
	options.push({
		value: 'all',
		label: i18n.baseText(`inbox.findings.slack.scope.all.${props.kind}`),
	});
	return options;
});

function onPick(value: unknown) {
	if (value !== 'source' && value !== 'project' && value !== 'all') return;
	setRule(props.finding, value);
}

/** The mock connect finishes the choice with the type-wide option. */
function connect() {
	preferences.value.slackConnected = true;
	setRule(props.finding, 'all');
}
</script>

<template>
	<div :class="$style.row" data-test-id="inbox-finding-slack">
		<N8nIcon icon="slack" size="medium" color="text-light" :class="$style.icon" />
		<template v-if="preferences.slackConnected">
			<N8nText size="small" color="text-light" :class="$style.label">{{
				i18n.baseText(`inbox.findings.slack.title.${kind}`)
			}}</N8nText>
			<N8nSelect2
				:model-value="scope"
				:items="items"
				size="small"
				variant="ghost"
				menu-width="content"
				:class="$style.select"
				:aria-label="i18n.baseText(`inbox.findings.slack.title.${kind}`)"
				data-test-id="inbox-finding-slack-scope"
				@update:model-value="onPick"
			/>
		</template>
		<template v-else>
			<N8nText size="small" color="text-light">{{
				i18n.baseText('inbox.findings.slack.connectPrompt')
			}}</N8nText>
			<N8nButton
				variant="ghost"
				size="small"
				:label="i18n.baseText('inbox.findings.preferences.slack.connect')"
				data-test-id="inbox-finding-slack-connect"
				@click="connect"
			/>
		</template>
	</div>
</template>

<style module lang="scss">
.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--lg);
	padding-top: var(--spacing--sm);
	border-top: var(--border);
}
.icon {
	flex-shrink: 0;
}
.label {
	white-space: nowrap;
}
.select {
	width: auto;
	min-width: 0;
}
</style>
