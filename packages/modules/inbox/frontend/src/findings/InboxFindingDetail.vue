<script setup lang="ts">
/**
 * DESIGN PREVIEW ONLY. The detail of a mock Inbox item. The actions do not change data: they close
 * the item in this browser tab, or open the page where the real action is.
 */
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nText } from '@n8n/design-system';
import { AGENT_BUILDER_VIEW } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';
import { useRouter } from 'vue-router';

import InboxFindingSlackRow from './InboxFindingSlackRow.vue';
import { COMPARE_MODEL_QUERY, type InboxFinding } from './inboxFindings';
import { isSlackRuleKind } from './useNotificationPreferences';

const props = defineProps<{ finding: InboxFinding }>();
const emit = defineEmits<{ close: [id: string] }>();
const i18n = useI18n();
const router = useRouter();
const toast = useToast();

const isOpen = computed(() => props.finding.state === 'open');
const modelColumns = ['model', 'reached', 'cost', 'time'] as const;

function previewOnly() {
	toast.showMessage({ type: 'info', title: i18n.baseText('inbox.findings.action.preview') });
}

function closeItem() {
	emit('close', props.finding.id);
}

/** Opens the Improve tab of the agent, with the row of the better model highlighted. */
function compare() {
	const source = props.finding.source;
	if (source?.type !== 'agent' || source.id.startsWith('mock-')) return previewOnly();
	void router.push({
		name: AGENT_BUILDER_VIEW,
		params: { projectId: props.finding.projectId, agentId: source.id },
		query: {
			section: 'improve',
			from: 'inbox',
			[COMPARE_MODEL_QUERY]: props.finding.compareModel,
		},
	});
}

function openSelfHealing() {
	if (props.finding.projectId.startsWith('mock-')) return previewOnly();
	void router.push({
		name: VIEWS.PROJECT_SETTINGS,
		params: { projectId: props.finding.projectId },
		hash: '#self-healing',
	});
}
</script>

<template>
	<section :class="$style.detail" data-test-id="inbox-finding-detail">
		<div :class="$style.columnTitle">
			<N8nText bold tag="h2" step="xl">{{ finding.title }}</N8nText>
		</div>
		<div :class="$style.tabRow">
			<N8nText size="small" color="text-light" data-test-id="inbox-finding-reason">{{
				i18n.baseText(`inbox.findings.reason.${finding.reason}`)
			}}</N8nText>
			<div v-if="isOpen" :class="$style.actions">
				<template v-if="finding.kind === 'fix'">
					<N8nButton
						variant="outline"
						size="small"
						:label="i18n.baseText('inbox.findings.action.close')"
						@click="closeItem"
					/>
					<N8nButton
						size="small"
						:label="i18n.baseText('inbox.findings.action.reviewFix')"
						@click="previewOnly"
					/>
				</template>
				<template v-else-if="finding.kind === 'improvement'">
					<N8nButton
						variant="outline"
						size="small"
						:label="i18n.baseText('inbox.findings.action.compare')"
						data-test-id="inbox-finding-compare"
						@click="compare"
					/>
					<N8nButton
						size="small"
						:label="i18n.baseText('inbox.findings.action.applyToDraft')"
						data-test-id="inbox-finding-apply"
						@click="previewOnly"
					/>
				</template>
				<template v-else-if="finding.kind === 'spend'">
					<N8nButton
						variant="outline"
						size="small"
						:label="i18n.baseText('inbox.findings.action.close')"
						@click="closeItem"
					/>
					<N8nButton
						size="small"
						:label="i18n.baseText('inbox.findings.action.openSelfHealing')"
						@click="openSelfHealing"
					/>
				</template>
				<template v-else>
					<N8nButton
						variant="outline"
						size="small"
						:label="i18n.baseText('inbox.findings.action.decline')"
						@click="closeItem"
					/>
					<N8nButton
						size="small"
						:label="i18n.baseText('inbox.findings.action.approve')"
						@click="closeItem"
					/>
				</template>
			</div>
			<N8nText v-else size="small" color="text-light">{{
				i18n.baseText('inbox.findings.closed')
			}}</N8nText>
		</div>
		<div :class="$style.body">
			<N8nText tag="p" size="medium" :class="$style.text">{{ finding.body }}</N8nText>
			<table v-if="finding.models" :class="$style.models" data-test-id="inbox-finding-models">
				<thead>
					<tr>
						<th />
						<th v-for="column in modelColumns" :key="column" scope="col">
							<N8nText size="small" color="text-light">{{
								i18n.baseText(`inbox.findings.models.${column}`)
							}}</N8nText>
						</th>
					</tr>
				</thead>
				<tbody>
					<tr v-for="row in ['now', 'better'] as const" :key="row">
						<th scope="row">
							<N8nText size="small" bold>{{
								i18n.baseText(`inbox.findings.models.${row}`)
							}}</N8nText>
						</th>
						<td v-for="column in modelColumns" :key="column">
							<N8nText size="small" :bold="row === 'better'">{{
								finding.models[row][column]
							}}</N8nText>
						</td>
					</tr>
				</tbody>
			</table>
		</div>
		<InboxFindingSlackRow
			v-if="isOpen && isSlackRuleKind(finding.kind)"
			:key="finding.id"
			:finding="finding"
			:kind="finding.kind"
			:class="$style.slack"
		/>
	</section>
</template>

<style module lang="scss">
.detail {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-height: 0;
	min-width: 0;
}
/* Same title and tab row as the self-healing result detail. */
.columnTitle {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--spacing--2xl);
	padding-bottom: var(--spacing--sm);
	overflow-wrap: anywhere;
}
.tabRow {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
	min-height: var(--height--lg);
	padding-bottom: var(--spacing--sm);
	border-bottom: var(--border);
}
.actions {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	gap: var(--spacing--2xs);
}
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	max-width: var(--review-activity--max-width);
	padding-top: var(--spacing--lg);
	overflow: auto;
}
.text {
	margin: 0;
}
/* The quiet last row of the item. */
.slack {
	margin-top: var(--spacing--lg);
	max-width: var(--review-activity--max-width);
}
.models {
	border-collapse: collapse;
	text-align: left;

	th,
	td {
		padding: var(--spacing--2xs) var(--spacing--lg) var(--spacing--2xs) 0;
		border-bottom: var(--border);
		font-weight: normal;
	}
}
</style>
