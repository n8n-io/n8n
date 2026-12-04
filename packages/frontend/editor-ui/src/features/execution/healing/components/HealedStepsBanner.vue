<script setup lang="ts">
import { ref, watch } from 'vue';
import {
	N8nButton,
	N8nCallout,
	N8nCheckbox,
	N8nDialog,
	N8nDialogBody,
	N8nDialogDescription,
	N8nDialogFooter,
	N8nDialogHeader,
	N8nDialogTitle,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { IRunData } from 'n8n-workflow';
import type { WorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { insertBrowserStepsBefore } from '@/features/execution/healing/insertBrowserSteps';
import { useHealedSteps } from '@/features/execution/healing/useHealedSteps';

const i18n = useI18n();

const props = defineProps<{
	runData?: IRunData;
	/** The workflow that Apply changes. */
	documentStore: WorkflowDocumentStore;
	/** Why the changes can't be applied from this run. Without it, the user can apply them. */
	blockedReason?: string;
}>();

const emit = defineEmits<{ applied: [count: number] }>();

const { steps } = useHealedSteps({
	runData: () => props.runData,
	documentStore: () => props.documentStore,
});

const open = ref(false);
const selected = ref(new Set<string>());

// Every step starts selected, because the user reviews the list before they apply it.
watch(
	open,
	(isOpen) => {
		if (isOpen) selected.value = new Set(steps.value.map((step) => step.nodeId));
	},
	{ immediate: true },
);

function toggle(nodeId: string, checked: boolean) {
	const next = new Set(selected.value);
	if (checked) next.add(nodeId);
	else next.delete(nodeId);
	selected.value = next;
}

function apply() {
	const chosen = steps.value.filter((step) => selected.value.has(step.nodeId));
	for (const step of chosen) {
		if (step.addedSteps.length > 0) {
			insertBrowserStepsBefore(
				props.documentStore,
				step.insertBefore,
				step.addedSteps.map((added) => added.parameters),
			);
		}
		if (step.targetChange) {
			props.documentStore.setNodeParameters(
				{ name: step.nodeName, value: step.targetChange.parameters },
				true,
			);
		}
	}
	open.value = false;
	emit('applied', chosen.length);
}
</script>

<template>
	<div>
		<N8nCallout
			v-if="steps.length > 0"
			theme="info"
			icon="wand-sparkles"
			:class="$style.banner"
			data-test-id="healed-steps-banner"
		>
			{{
				i18n.baseText('browserScript.healed.banner', {
					interpolate: { count: String(steps.length) },
				})
			}}
			<template #actions>
				<N8nButton
					type="secondary"
					size="small"
					:label="
						i18n.baseText(
							blockedReason ? 'browserScript.healed.view' : 'browserScript.healed.review',
						)
					"
					data-test-id="healed-steps-review"
					@click="open = true"
				/>
			</template>
		</N8nCallout>

		<N8nDialog v-model:open="open" size="large">
			<N8nDialogHeader>
				<N8nDialogTitle>{{ i18n.baseText('browserScript.healed.title') }}</N8nDialogTitle>
				<N8nDialogDescription>
					{{ blockedReason ?? i18n.baseText('browserScript.healed.description') }}
				</N8nDialogDescription>
			</N8nDialogHeader>
			<N8nDialogBody>
				<ul :class="$style.list">
					<li v-for="step in steps" :key="step.nodeId" :class="$style.row">
						<N8nText v-if="blockedReason" bold>{{ step.nodeName }}</N8nText>
						<N8nCheckbox
							v-else
							:model-value="selected.has(step.nodeId)"
							:label="step.nodeName"
							:data-test-id="`healed-step-${step.nodeId}`"
							@update:model-value="(value: boolean) => toggle(step.nodeId, value)"
						/>
						<N8nText v-if="step.intent" size="small" color="text-light">{{ step.intent }}</N8nText>
						<div :class="$style.change">
							<template v-for="added in step.addedSteps" :key="added.element">
								<N8nText size="small" color="text-light">
									{{ i18n.baseText('browserScript.healed.addBefore') }}
								</N8nText>
								<code>{{
									i18n.baseText('browserScript.healed.addBefore.click', {
										interpolate: { element: added.element },
									})
								}}</code>
							</template>
							<template v-if="step.targetChange">
								<N8nText size="small" color="text-light">
									{{ i18n.baseText('browserScript.healed.before') }}
								</N8nText>
								<code>{{ step.targetChange.before }}</code>
								<N8nText size="small" color="text-light">
									{{ i18n.baseText('browserScript.healed.after') }}
								</N8nText>
								<code>{{ step.targetChange.after }}</code>
							</template>
						</div>
					</li>
				</ul>
			</N8nDialogBody>
			<N8nDialogFooter>
				<N8nButton
					type="secondary"
					:label="
						i18n.baseText(
							blockedReason ? 'browserScript.healed.close' : 'browserScript.healed.cancel',
						)
					"
					@click="open = false"
				/>
				<N8nButton
					v-if="!blockedReason"
					:label="i18n.baseText('browserScript.healed.apply')"
					:disabled="selected.size === 0"
					data-test-id="healed-steps-apply"
					@click="apply"
				/>
			</N8nDialogFooter>
		</N8nDialog>
	</div>
</template>

<style lang="scss" module>
.banner {
	position: absolute;
	top: var(--spacing--sm);
	left: 50%;
	transform: translateX(-50%);
	z-index: 10;
}

.list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	margin: 0;
	padding: 0;
	list-style: none;
}

.row {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding-bottom: var(--spacing--sm);
	border-bottom: var(--border);
}

.change {
	display: grid;
	grid-template-columns: auto 1fr;
	gap: var(--spacing--4xs) var(--spacing--xs);
	align-items: baseline;
}
</style>
