<script lang="ts" setup>
import type {
	GatewayConfirmationRequiredPayload,
	InstanceGatewayResourceDecision,
} from '@n8n/api-types';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { N8nApprovalCard, type ApprovalOption } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { redactTelemetryProperties } from '@n8n/telemetry';
import { computed } from 'vue';
import { useThread } from '../instanceAi.store';
import { formatSavedLoginDate } from '@/features/ai/instanceAi/cloudBrowserAgents';

const props = defineProps<{
	requestId: string;
	kind?: GatewayConfirmationRequiredPayload['kind'];
	resource: string;
	description: string;
	options: InstanceGatewayResourceDecision[];
	/** The user's saved login for the site. Only for `host-with-saved-login`. */
	savedLogin?: GatewayConfirmationRequiredPayload['savedLogin'];
	/** The task that asks. Several tasks can ask at the same time. */
	taskTitle: string;
}>();

const i18n = useI18n();
const telemetry = useTelemetry();
const rootStore = useRootStore();
const thread = useThread();

// The title names the task, since parallel tasks ask one after another.
const title = computed(() =>
	props.kind === 'credential-write'
		? i18n.baseText('instanceAi.cloudBrowserConfirmation.credentialPrompt', {
				interpolate: { task: props.taskTitle },
			})
		: i18n.baseText('instanceAi.cloudBrowserConfirmation.hostPrompt', {
				interpolate: { host: props.resource, task: props.taskTitle },
			}),
);

const details = computed(() => {
	if (props.kind === 'credential-write') return props.description;
	if (props.kind === 'host-with-saved-login' && props.savedLogin) {
		return i18n.baseText('instanceAi.cloudBrowserConfirmation.savedLoginDetails', {
			interpolate: {
				domain: props.savedLogin.domain,
				date: formatSavedLoginDate(props.savedLogin.savedAt),
			},
		});
	}
	return props.resource;
});

// Same layout as the domain access card: persistent option first, deny last.
// Only the options the request offers are shown.
const approvalOptions = computed<ApprovalOption[]>(() => {
	const list: ApprovalOption[] = [];
	if (props.options.includes('allowForSession')) {
		list.push({
			key: 'allowForSession',
			icon: 'check',
			label: i18n.baseText('instanceAi.domainAccess.allowDomain', {
				interpolate: { domain: props.resource },
			}),
			suffix: i18n.baseText('instanceAi.confirmation.alwaysAllowSuffix'),
			testId: 'cloud-browser-decision-allow-session',
		});
	}
	if (props.options.includes('allowOnce')) {
		list.push({
			key: 'allowOnce',
			icon: 'check',
			label: i18n.baseText('instanceAi.domainAccess.allowOnce'),
			testId: 'cloud-browser-decision-allow-once',
		});
	}
	if (props.options.includes('allowWithSavedLogin')) {
		list.push({
			key: 'allowWithSavedLogin',
			icon: 'check',
			label: i18n.baseText('instanceAi.cloudBrowserConfirmation.allowWithSavedLogin'),
			testId: 'cloud-browser-decision-allow-with-saved-login',
		});
	}
	if (props.options.includes('allowWithoutSavedLogin')) {
		list.push({
			key: 'allowWithoutSavedLogin',
			icon: 'check',
			label: i18n.baseText('instanceAi.cloudBrowserConfirmation.allowWithoutSavedLogin'),
			testId: 'cloud-browser-decision-allow-without-saved-login',
		});
	}
	if (props.options.includes('denyOnce')) {
		list.push({
			key: 'denyOnce',
			icon: 'ban',
			label: i18n.baseText('instanceAi.domainAccess.deny'),
			withArrow: false,
			testId: 'cloud-browser-decision-deny',
		});
	}
	return list;
});

function onSelect(key: string) {
	const decision = props.options.find((option) => option === key);
	if (!decision) return;
	const tc = thread.findToolCallByRequestId(props.requestId);
	const eventProps = {
		thread_id: thread.id,
		input_thread_id: tc?.confirmation?.inputThreadId ?? '',
		instance_id: rootStore.instanceId,
		type: 'resource-decision',
		browser: 'cloud',
		resource_kind: props.kind ?? 'host',
		provided_inputs: [{ label: props.resource, options: props.options, option_chosen: decision }],
		skipped_inputs: [],
	};
	// Same event as the user's browser card. `resource` can be an internal host, so it goes
	// through the redaction like any other free-form value.
	telemetry.track(
		'User finished providing input',
		redactTelemetryProperties(eventProps, { redactDates: true }),
	);
	void thread.confirmResourceDecision(props.requestId, decision);
}
</script>

<template>
	<N8nApprovalCard
		:title="title"
		title-size="medium"
		:description="details"
		:options="approvalOptions"
		@select="onSelect"
	/>
</template>
