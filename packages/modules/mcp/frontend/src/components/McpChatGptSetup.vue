<script setup lang="ts">
import { computed, ref } from 'vue';
import { I18nT } from 'vue-i18n';
import { useI18n } from '@n8n/i18n';
import type { BaseTextKey } from '@n8n/i18n';
import {
	N8nButton,
	N8nIcon,
	N8nItem,
	N8nSegmentControl,
	N8nStepper,
	N8nText,
} from '@n8n/design-system';
import type { SegmentOption } from '@n8n/design-system';
import { CHATGPT_PLUGINS_URL } from '../mcp.constants';
import ConnectionParameter from './ConnectionParameter.vue';
import McpConfigSnippet from './McpConfigSnippet.vue';
import McpSetupHint from './McpSetupHint.vue';

/** The copy actions of the guide, named as the copy telemetry of the dialog names them. */
type ChatGptSetupCopyParameter = 'server-url' | 'test-prompt';

type ChatGptPlatform = 'web' | 'desktop';

type StepId =
	| 'copyUrl'
	| 'openPlugins'
	| 'createPlugin'
	| 'installPlugin'
	| 'openSettings'
	| 'addServer'
	| 'signIn';

defineProps<{
	/** The MCP server URL of this instance, which the user pastes into ChatGPT. */
	serverUrl: string;
}>();

const emit = defineEmits<{
	copy: [parameter: ChatGptSetupCopyParameter];
}>();

const i18n = useI18n();

// The user types these values in ChatGPT, so they are the same in all locales.
const SERVER_NAME = 'n8n';
const PLUGIN_MENTION = '@';
const MCP_COMMAND = '/mcp';

const STEPS: Record<ChatGptPlatform, StepId[]> = {
	web: ['copyUrl', 'openPlugins', 'createPlugin', 'installPlugin'],
	desktop: ['copyUrl', 'openSettings', 'addServer', 'signIn'],
};

const STEP_TITLES: Record<StepId, BaseTextKey> = {
	copyUrl: 'settings.mcp.connectDialog.chatgpt.copyUrl.title',
	openPlugins: 'settings.mcp.connectDialog.chatgpt.web.openPlugins.title',
	createPlugin: 'settings.mcp.connectDialog.chatgpt.web.createPlugin.title',
	installPlugin: 'settings.mcp.connectDialog.chatgpt.web.installPlugin.title',
	openSettings: 'settings.mcp.connectDialog.chatgpt.desktop.openSettings.title',
	addServer: 'settings.mcp.connectDialog.chatgpt.desktop.addServer.title',
	signIn: 'settings.mcp.connectDialog.chatgpt.desktop.signIn.title',
};

const TITLE_ROW_STEP: StepId = 'openPlugins';

const platform = ref<ChatGptPlatform>('web');
const isWeb = computed(() => platform.value === 'web');

const steps = computed(() =>
	STEPS[platform.value].map((id) => ({
		id,
		// The Open Plugins step draws its own title, so that the button can sit beside it.
		title: id === TITLE_ROW_STEP ? '' : i18n.baseText(STEP_TITLES[id]),
	})),
);

const platformOptions = computed<Array<SegmentOption<ChatGptPlatform>>>(() => [
	{ label: i18n.baseText('settings.mcp.connectDialog.chatgpt.platform.web'), value: 'web' },
	{ label: i18n.baseText('settings.mcp.connectDialog.chatgpt.platform.desktop'), value: 'desktop' },
]);
const checkDescriptionKey = computed<BaseTextKey>(() =>
	isWeb.value
		? 'settings.mcp.connectDialog.chatgpt.check.web.description'
		: 'settings.mcp.connectDialog.chatgpt.check.desktop.description',
);
const testPrompt = computed(() => i18n.baseText('settings.mcp.connectDialog.chatgpt.check.prompt'));
</script>

<template>
	<N8nItem orientation="vertical" data-divider="none" data-test-id="mcp-chatgpt-setup">
		<template #content>
			<div :class="$style.platform">
				<N8nSegmentControl
					v-model="platform"
					:options="platformOptions"
					:aria-label="i18n.baseText('settings.mcp.connectDialog.chatgpt.platform.label')"
					data-test-id="mcp-chatgpt-platform"
				>
					<template #option="option">
						<!-- PostHog masks the text of a click, so the data-attr tells the two options apart. -->
						<span :data-attr="`mcp-chatgpt-platform-${option.value}`">{{ option.label }}</span>
					</template>
				</N8nSegmentControl>
				<N8nText v-if="!isWeb" tag="p" step="sm" color="text-light">
					{{ i18n.baseText('settings.mcp.connectDialog.chatgpt.desktop.description') }}
				</N8nText>
			</div>
		</template>
	</N8nItem>

	<N8nItem>
		<N8nStepper :steps="steps" :class="$style.steps" data-test-id="mcp-chatgpt-steps">
			<template #default="{ step }">
				<div
					:class="[
						$style['step-body'],
						{ [$style['step-body--title-row']]: step.id === TITLE_ROW_STEP },
					]"
					:data-test-id="`mcp-chatgpt-step-${step.id}`"
				>
					<ConnectionParameter
						v-if="step.id === 'copyUrl'"
						id="mcp-chatgpt-server-url"
						:class="$style['full-width']"
						:label="''"
						:value="serverUrl"
						@copy="emit('copy', 'server-url')"
					/>

					<template v-else-if="step.id === 'openPlugins'">
						<div :class="$style['title-row']">
							<N8nText step="sm" bold>
								{{ i18n.baseText(STEP_TITLES.openPlugins) }}
							</N8nText>
							<N8nButton
								variant="outline"
								size="medium"
								:href="CHATGPT_PLUGINS_URL"
								target="_blank"
								data-test-id="mcp-chatgpt-open-plugins"
								data-attr="mcp-chatgpt-open-plugins"
							>
								{{ i18n.baseText('settings.mcp.connectDialog.chatgpt.web.openPlugins.button') }}
								<N8nIcon icon="external-link" size="small" />
							</N8nButton>
						</div>
						<N8nText tag="p" step="sm" color="text-light">
							<I18nT
								keypath="settings.mcp.connectDialog.chatgpt.web.openPlugins.description"
								scope="global"
							>
								<template #add>
									<strong :class="$style['ui-label']">{{
										i18n.baseText('settings.mcp.connectDialog.chatgpt.label.add')
									}}</strong>
								</template>
								<template #option>
									<strong :class="$style['ui-label']">{{
										i18n.baseText('settings.mcp.connectDialog.chatgpt.label.addCustomMcpServer')
									}}</strong>
								</template>
							</I18nT>
						</N8nText>
						<McpSetupHint
							:title="
								i18n.baseText('settings.mcp.connectDialog.chatgpt.web.openPlugins.missing.title')
							"
							tracking-id="mcp-chatgpt-hint-missing-option"
							data-test-id="mcp-chatgpt-hint-missing-option"
						>
							<N8nText tag="p" step="sm" color="text-light">
								{{
									i18n.baseText(
										'settings.mcp.connectDialog.chatgpt.web.openPlugins.missing.description',
									)
								}}
							</N8nText>
						</McpSetupHint>
					</template>

					<N8nText v-else-if="step.id === 'createPlugin'" tag="p" step="sm" color="text-light">
						<I18nT
							keypath="settings.mcp.connectDialog.chatgpt.web.createPlugin.description"
							scope="global"
						>
							<template #name>
								<strong :class="$style['ui-label']">{{ SERVER_NAME }}</strong>
							</template>
							<template #connection>
								<strong :class="$style['ui-label']">{{
									i18n.baseText('settings.mcp.connectDialog.chatgpt.label.connection')
								}}</strong>
							</template>
							<template #auth>
								<strong :class="$style['ui-label']">{{
									i18n.baseText('settings.mcp.connectDialog.chatgpt.label.oauth')
								}}</strong>
							</template>
							<template #consent>
								<strong :class="$style['ui-label']">{{
									i18n.baseText('settings.mcp.connectDialog.chatgpt.label.consent')
								}}</strong>
							</template>
							<template #create>
								<strong :class="$style['ui-label']">{{
									i18n.baseText('settings.mcp.connectDialog.chatgpt.label.createAsPlugin')
								}}</strong>
							</template>
						</I18nT>
					</N8nText>

					<N8nText v-else-if="step.id === 'installPlugin'" tag="p" step="sm" color="text-light">
						{{ i18n.baseText('settings.mcp.connectDialog.chatgpt.web.installPlugin.description') }}
					</N8nText>

					<template v-else-if="step.id === 'openSettings'">
						<N8nText tag="p" step="sm" color="text-light">
							<I18nT
								keypath="settings.mcp.connectDialog.chatgpt.desktop.openSettings.description"
								scope="global"
							>
								<template #plugins>
									<strong :class="$style['ui-label']">{{
										i18n.baseText('settings.mcp.connectDialog.chatgpt.label.plugins')
									}}</strong>
								</template>
								<template #add>
									<strong :class="$style['ui-label']">{{
										i18n.baseText('settings.mcp.connectDialog.chatgpt.label.add')
									}}</strong>
								</template>
								<template #option>
									<strong :class="$style['ui-label']">{{
										i18n.baseText('settings.mcp.connectDialog.chatgpt.label.addMcpServer')
									}}</strong>
								</template>
							</I18nT>
						</N8nText>
						<McpSetupHint
							:title="
								i18n.baseText(
									'settings.mcp.connectDialog.chatgpt.desktop.openSettings.existing.title',
								)
							"
							tracking-id="mcp-chatgpt-hint-existing-server"
							data-test-id="mcp-chatgpt-hint-existing-server"
						>
							<N8nText tag="p" step="sm" color="text-light">
								{{
									i18n.baseText(
										'settings.mcp.connectDialog.chatgpt.desktop.openSettings.existing.description',
									)
								}}
							</N8nText>
						</McpSetupHint>
					</template>

					<N8nText v-else-if="step.id === 'addServer'" tag="p" step="sm" color="text-light">
						<I18nT
							keypath="settings.mcp.connectDialog.chatgpt.desktop.addServer.description"
							scope="global"
						>
							<template #name>
								<strong :class="$style['ui-label']">{{ SERVER_NAME }}</strong>
							</template>
							<template #transport>
								<strong :class="$style['ui-label']">{{
									i18n.baseText('settings.mcp.connectDialog.chatgpt.label.streamableHttp')
								}}</strong>
							</template>
							<template #url>
								<strong :class="$style['ui-label']">{{
									i18n.baseText('settings.mcp.connectDialog.chatgpt.label.url')
								}}</strong>
							</template>
							<template #save>
								<strong :class="$style['ui-label']">{{
									i18n.baseText('settings.mcp.connectDialog.chatgpt.label.save')
								}}</strong>
							</template>
							<template #restart>
								<strong :class="$style['ui-label']">{{
									i18n.baseText('settings.mcp.connectDialog.chatgpt.label.restart')
								}}</strong>
							</template>
						</I18nT>
					</N8nText>

					<N8nText v-else-if="step.id === 'signIn'" tag="p" step="sm" color="text-light">
						<I18nT
							keypath="settings.mcp.connectDialog.chatgpt.desktop.signIn.description"
							scope="global"
						>
							<template #authenticate>
								<strong :class="$style['ui-label']">{{
									i18n.baseText('settings.mcp.connectDialog.chatgpt.label.authenticate')
								}}</strong>
							</template>
						</I18nT>
					</N8nText>
				</div>
			</template>
		</N8nStepper>
	</N8nItem>

	<N8nItem orientation="vertical" data-divider="none">
		<template #content>
			<div :class="$style.hints">
				<McpSetupHint
					:title="i18n.baseText('settings.mcp.connectDialog.chatgpt.check.title')"
					tracking-id="mcp-chatgpt-hint-check-connection"
					data-test-id="mcp-chatgpt-hint-check-connection"
				>
					<N8nText tag="p" step="sm" color="text-light">
						<I18nT :keypath="checkDescriptionKey" scope="global">
							<template #trigger>
								<strong :class="$style['ui-label']">{{
									isWeb ? PLUGIN_MENTION : MCP_COMMAND
								}}</strong>
							</template>
						</I18nT>
					</N8nText>
					<McpConfigSnippet
						:class="$style['full-width']"
						wrap
						language="text"
						:value="testPrompt"
						@copy="emit('copy', 'test-prompt')"
					/>
					<N8nText tag="p" step="sm" color="text-light">
						{{ i18n.baseText('settings.mcp.connectDialog.chatgpt.check.result') }}
					</N8nText>
				</McpSetupHint>
			</div>
		</template>
	</N8nItem>
</template>

<style lang="scss" module>
.platform {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
}

.steps {
	padding-block-start: var(--spacing--2xs);
}

.step-body {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--2xs);
	margin-block-start: var(--spacing--3xs);
}

/* Copy fields and snippets span the step, like the full-width fields of the other clients. */
/* Pulls the title row up by the space above the step title, so it lines up with the step number. */
.step-body--title-row {
	margin-block-start: calc(-1 * var(--spacing--3xs));
}

.title-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--xs);
	align-self: stretch;
}

.full-width {
	align-self: stretch;
	width: 100%;
}

/* Names of the ChatGPT controls that the user selects. */
.ui-label {
	font-weight: var(--font-weight--medium);
	color: var(--color--text);
}

.hints {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}
</style>
