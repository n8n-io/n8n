<script setup lang="ts">
import {
	mcpServerSlugSchema,
	type McpServerShare,
	type McpServerShareClickClient,
	type McpServerShareClickMethod,
} from '@n8n/api-types';
import { useDocumentTitle } from '@n8n/composables/useDocumentTitle';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { N8nCard, N8nIcon, N8nLogo, N8nSpinner, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ResponseError } from '@n8n/rest-api-client';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';
import { computed, ref, watch } from 'vue';
import { I18nT } from 'vue-i18n';
import { useRoute } from 'vue-router';

import ClaudeIcon from '../assets/client-icons/claude.svg?component';
import CursorIcon from '../assets/client-icons/cursor.svg?component';
import OpenAiIcon from '../assets/client-icons/openai.svg?component';
import McpServerClientSetup from '../components/McpServerClientSetup.vue';
import {
	getMcpServerPublicShare,
	getMcpServerShare,
	trackMcpServerPublicShareClick,
} from '../mcp-servers.api';

const i18n = useI18n();
const route = useRoute();
const rootStore = useRootStore();
const usersStore = useUsersStore();
const documentTitle = useDocumentTitle();

const share = ref<McpServerShare | null>(null);
const state = ref<'loading' | 'ready' | 'notFound' | 'error'>('loading');

const slug = computed(() => String(route.params.slug ?? ''));
const latestFetch = useLatestFetch();
const signedIn = computed(() => !!usersStore.currentUser);

/**
 * A signed-in person reads the signed-in route, which gives the tools to a person who can
 * connect. A person who is not signed in reads the public route: a 401 from any REST call
 * would send a signed-in person to "Session expired".
 */
async function load() {
	const isLatest = latestFetch.next();
	// Another slug in the same page: drop the old server at once.
	share.value = null;
	state.value = 'loading';
	// vue-router decodes the param, so a crafted link could point the request at another route.
	if (!mcpServerSlugSchema.safeParse(slug.value).success) {
		state.value = 'notFound';
		documentTitle.set(i18n.baseText('mcpServers.share.title'));
		return;
	}
	try {
		const response = signedIn.value
			? await getMcpServerShare(rootStore.restApiContext, slug.value)
			: await getMcpServerPublicShare(rootStore.restApiContext, slug.value);
		if (!isLatest()) return;
		share.value = response;
		state.value = 'ready';
		// The backend sends the page view, also for a person who is not signed in.
		documentTitle.set(share.value.name);
	} catch (error) {
		if (!isLatest()) return;
		state.value =
			error instanceof ResponseError && error.httpStatusCode === 404 ? 'notFound' : 'error';
		documentTitle.set(i18n.baseText('mcpServers.share.title'));
	}
}

// The router reuses this page for another slug, so a slug change loads again.
watch(slug, load, { immediate: true });

const failureText = computed(() =>
	state.value === 'notFound'
		? {
				title: i18n.baseText('mcpServers.share.notFound.title'),
				description: i18n.baseText('mcpServers.share.notFound.description'),
			}
		: {
				title: i18n.baseText('mcpServers.share.error.title'),
				description: i18n.baseText('mcpServers.share.error.description'),
			},
);

const serverUrl = computed(() => (share.value ? new URL(share.value.serverUrl) : null));

type ShareTool = Extract<McpServerShare, { canConnect: true }>['tools'][number];

/** The tools of the server first, then the tools of each connector under its title. */
const toolGroups = computed(() => {
	const tools = share.value?.canConnect ? share.value.tools : [];
	const groups: Array<{ connector?: string; title?: string; tools: ShareTool[] }> = [];
	for (const tool of tools) {
		let group = groups.find((candidate) => candidate.connector === tool.connector);
		if (!group) {
			group = {
				...(tool.connector && {
					connector: tool.connector,
					title: tool.connectorTitle ?? tool.connector,
				}),
				tools: [],
			};
			groups.push(group);
		}
		group.tools.push(tool);
	}
	return groups;
});

function onPublicClick(payload: {
	client: McpServerShareClickClient;
	method: McpServerShareClickMethod;
}) {
	if (!share.value || signedIn.value) return;
	void trackMcpServerPublicShareClick(rootStore.restApiContext, share.value.slug, payload).catch(
		() => undefined,
	);
}
</script>

<template>
	<div :class="$style.page" data-test-id="mcp-share-page">
		<div v-if="state === 'loading'" :class="$style.center">
			<N8nSpinner type="dots" size="large" />
		</div>

		<N8nCard v-else-if="state !== 'ready' || !share" :class="$style.card">
			<div :class="$style.message" data-test-id="mcp-share-not-found">
				<N8nIcon icon="circle-help" size="xlarge" />
				<N8nText tag="h1" step="lg" bold>{{ failureText.title }}</N8nText>
				<N8nText color="text-light">{{ failureText.description }}</N8nText>
			</div>
		</N8nCard>

		<N8nCard v-else :class="$style.card">
			<div :class="$style.body">
				<header :class="$style.header">
					<div :class="$style.pair" aria-hidden="true">
						<div :class="$style.end">
							<div :class="[$style.tile, $style.clients]">
								<ClaudeIcon :class="$style.clientIcon" />
								<OpenAiIcon :class="[$style.clientIcon, $style.monochrome]" />
								<CursorIcon :class="[$style.clientIcon, $style.monochrome]" />
								<N8nIcon icon="mcp" :class="$style.clientIcon" />
							</div>
							<N8nText size="xsmall" color="text-light">
								{{ i18n.baseText('mcpServers.share.pair.client') }}
							</N8nText>
						</div>
						<span :class="$style.connector" />
						<div :class="$style.end">
							<div :class="$style.tile">
								<N8nLogo size="small" :collapsed="true" release-channel="stable" />
							</div>
							<N8nText size="xsmall" color="text-light">
								{{ i18n.baseText('mcpServers.share.pair.n8n') }}
							</N8nText>
						</div>
					</div>
					<N8nText tag="h1" step="xl" bold data-test-id="mcp-share-name">
						{{ i18n.baseText('mcpServers.share.heading', { interpolate: { name: share.name } }) }}
					</N8nText>
					<N8nText color="text-light" data-test-id="mcp-share-who">
						{{ i18n.baseText('mcpServers.share.kind') }}
						<I18nT
							v-if="share.projectType === 'team' || share.projectName"
							:keypath="
								share.projectType === 'team'
									? 'mcpServers.share.who.team'
									: 'mcpServers.share.who.personal'
							"
							scope="global"
						>
							<template #project>
								<strong :class="$style.emphasis">{{ share.projectName }}</strong>
							</template>
							<template #owner>
								<strong :class="$style.emphasis">{{ share.projectName }}</strong>
							</template>
						</I18nT>
						<template v-else>
							{{ i18n.baseText('mcpServers.share.who.personalUnnamed') }}
						</template>
					</N8nText>
					<span :class="$style.host" data-test-id="mcp-share-host">
						<N8nIcon
							v-if="serverUrl?.protocol === 'https:'"
							icon="lock"
							size="small"
							color="success"
							data-test-id="mcp-share-host-lock"
						/>
						{{ serverUrl?.host }}
					</span>
					<N8nText v-if="share.canConnect && share.description" tag="p">
						{{ share.description }}
					</N8nText>
				</header>

				<section :class="$style.section">
					<McpServerClientSetup
						:server="share"
						surface="share_page"
						:signed-in="signedIn"
						@public-click="onPublicClick"
					/>
				</section>

				<section v-if="share.canConnect" :class="$style.section" data-test-id="mcp-share-tools">
					<N8nText tag="h2" step="md" bold>
						{{ i18n.baseText('mcpServers.share.tools.title') }}
					</N8nText>
					<N8nText v-if="share.tools.length === 0" size="small" color="text-light">
						{{ i18n.baseText('mcpServers.share.tools.empty') }}
					</N8nText>
					<div
						v-for="group in toolGroups"
						:key="group.connector ?? ''"
						:class="$style.toolGroup"
						:data-test-id="`mcp-share-tools-${group.connector ?? 'server'}`"
					>
						<N8nText v-if="group.connector" size="small" bold>
							{{ group.title }}
							<span v-if="group.title !== group.connector" :class="$style.toolName">
								· {{ group.connector }}_
							</span>
						</N8nText>
						<div v-for="tool in group.tools" :key="tool.toolName" :class="$style.tool">
							<N8nText size="small" :class="$style.toolName">{{ tool.toolName }}</N8nText>
							<N8nText size="small" color="text-light">{{ tool.description }}</N8nText>
						</div>
					</div>
				</section>
			</div>
		</N8nCard>
	</div>
</template>

<style lang="scss" module>
.page {
	// The auth layout is a narrow column. This page covers the whole window.
	position: fixed;
	inset: 0;
	z-index: 1;
	display: flex;
	justify-content: center;
	align-items: flex-start;
	padding: var(--spacing--2xl) var(--spacing--sm);
	background: var(--background--subtle);
	box-sizing: border-box;
	overflow-y: auto;
}

.center {
	display: flex;
	align-items: center;
	justify-content: center;
	padding: var(--spacing--2xl);
}

.card {
	width: 100%;
	max-width: 720px;
	height: fit-content;
}

.message {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--sm);
	width: 100%;
	padding: var(--spacing--xl);
	text-align: center;
}

.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
	padding: var(--spacing--xs);
}

.header,
.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.section {
	gap: var(--spacing--sm);
	padding-top: var(--spacing--md);
	border-top: var(--border);
}

.header {
	align-items: center;
	text-align: center;
}

.pair {
	--tile-size: calc(var(--spacing--2xl) + var(--spacing--2xs));

	display: flex;
	align-items: flex-start;
	margin-bottom: var(--spacing--xs);
}

.end {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--3xs);
	width: calc(var(--spacing--2xl) * 2);
}

.tile {
	display: grid;
	place-items: center;
	width: var(--tile-size);
	height: var(--tile-size);
	border: var(--border);
	border-radius: var(--radius--sm);
	background: var(--background--subtle);
}

.clients {
	grid-template-columns: 1fr 1fr;
	gap: var(--spacing--3xs);
	padding: var(--spacing--2xs);
}

.clientIcon {
	width: var(--spacing--sm);
	height: var(--spacing--sm);
	color: var(--text-color);
}

.monochrome path {
	fill: currentColor;
}

.connector {
	position: relative;
	width: var(--spacing--3xl);
	margin-top: calc(var(--tile-size) / 2);
	border-top: 2px dashed var(--border-color);

	&::after {
		content: '';
		position: absolute;
		top: calc(-1 * var(--spacing--3xs));
		left: 50%;
		width: var(--spacing--2xs);
		height: var(--spacing--2xs);
		margin-left: calc(-1 * var(--spacing--4xs));
		border-radius: 50%;
		background: var(--color--success);
	}
}

.host {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	font-family: var(--font-family--monospace);
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
}

// The base style of `strong` is the medium weight, too close to the regular text to show.
.emphasis {
	font-weight: var(--font-weight--bold);
}

.tool {
	display: grid;
	grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
	gap: var(--spacing--sm);
	padding: var(--spacing--2xs) 0;
	border-bottom: var(--border);
}

.toolName {
	font-family: var(--font-family--monospace);
	overflow-wrap: anywhere;
}

.toolGroup {
	display: flex;
	flex-direction: column;
}
</style>
