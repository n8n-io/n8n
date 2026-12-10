<script lang="ts" setup>
import { N8nApprovalCard, type ApprovalOption } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import type { InstanceAiApprovalAskReason, InstanceAiConfirmRequest } from '@n8n/api-types';
import { computed, ref } from 'vue';

import ApprovalAskReason from '@/features/ai/shared/components/ApprovalAskReason.vue';

type DomainAction = 'allow_once' | 'allow_domain' | 'allow_all';

interface DomainProps {
	severity?: string;
	/** Why the "Approve for me" mode showed the card. */
	askReason?: InstanceAiApprovalAskReason;
	url: string;
	host: string;
	/** Every request that one decision covers. A request without a host is known only at runtime. */
	requests?: Array<{ url: string; host?: string }>;
	query?: never;
}

interface WebSearchProps {
	severity?: string;
	askReason?: InstanceAiApprovalAskReason;
	query: string;
	url?: never;
	host?: never;
	requests?: never;
}

const props = defineProps<DomainProps | WebSearchProps>();

const emit = defineEmits<{
	/** The user's decision, as the Assistant confirm body. The parent sends it. */
	decide: [body: InstanceAiConfirmRequest];
}>();

const i18n = useI18n();
const resolved = ref(false);

const isWebSearch = computed(() => props.query !== undefined);
const isDestructive = computed(() => props.severity === 'destructive');

const hosts = computed(() => [
	...new Set(
		props.requests?.flatMap(({ host }) => (host ? [host] : [])) ?? (props.host ? [props.host] : []),
	),
]);
const isMultiHost = computed(() => hosts.value.length > 1);
// A destination known only at runtime cannot be allowed for later requests.
const hasRuntimeRequest = computed(
	() => props.requests?.some(({ host }) => host === undefined) ?? false,
);

const promptText = computed(() => {
	if (isWebSearch.value) return i18n.baseText('instanceAi.webSearch.prompt');
	if (hasRuntimeRequest.value) return i18n.baseText('instanceAi.domainAccess.promptRequests');
	if (isMultiHost.value) {
		return i18n.baseText('instanceAi.domainAccess.promptHosts', {
			interpolate: { count: String(hosts.value.length) },
		});
	}
	return i18n.baseText('instanceAi.domainAccess.prompt', {
		interpolate: { domain: props.host ?? '' },
	});
});

// One decision covers every listed request, so the card shows all of them.
const previewText = computed(() => {
	if (isWebSearch.value) return props.query ?? '';
	if (props.requests?.length) return props.requests.map(({ url }) => url).join('\n');
	return props.url ?? '';
});

const persistentLabel = computed(() => {
	if (isWebSearch.value) return i18n.baseText('instanceAi.webSearch.allowThread');
	if (isMultiHost.value) return i18n.baseText('instanceAi.domainAccess.allowHosts');
	return i18n.baseText('instanceAi.domainAccess.allowDomain', {
		interpolate: { domain: props.host ?? '' },
	});
});

// Mirrors the floating-approval layout: persistent option first, single-use
// allow next, deny last. Destructive hides the persistent row by design. A
// card with a runtime destination hides it too, also for the known domains on
// that card: one answer covers the whole card, and "Always allow" must not
// look like it covers the runtime destination.
const options = computed<ApprovalOption[]>(() => {
	const list: ApprovalOption[] = [];
	if (!isDestructive.value && !hasRuntimeRequest.value) {
		list.push({
			key: 'allow_domain',
			icon: 'check',
			label: persistentLabel.value,
			suffix: i18n.baseText('instanceAi.confirmation.alwaysAllowSuffix'),
			testId: 'domain-access-allow-domain',
		});
	}
	list.push({
		key: 'allow_once',
		icon: 'check',
		label: i18n.baseText('instanceAi.domainAccess.allowOnce'),
		destructive: isDestructive.value,
		testId: 'domain-access-allow-once',
	});
	list.push({
		key: 'deny',
		icon: 'ban',
		label: i18n.baseText('instanceAi.domainAccess.deny'),
		withArrow: false,
		testId: 'domain-access-deny',
	});
	return list;
});

function handleAction(approved: boolean, domainAccessAction?: DomainAction) {
	resolved.value = true;
	const body: InstanceAiConfirmRequest =
		approved && domainAccessAction
			? { kind: 'domainAccessApprove', domainAccessAction }
			: { kind: 'domainAccessDeny' };
	emit('decide', body);
}

function onSelect(key: string) {
	if (key === 'deny') {
		handleAction(false);
		return;
	}
	if (key === 'allow_once' || key === 'allow_domain' || key === 'allow_all') {
		handleAction(true, key);
	}
}
</script>

<template>
	<N8nApprovalCard
		v-if="!resolved"
		:title="promptText"
		title-size="medium"
		:description="previewText"
		:options="options"
		@select="onSelect"
	>
		<template v-if="askReason" #description>
			<ApprovalAskReason :description="previewText" :reason="askReason" />
		</template>
	</N8nApprovalCard>
</template>
