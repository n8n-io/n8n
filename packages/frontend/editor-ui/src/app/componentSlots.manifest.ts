import { componentRegistry } from '@n8n/frontend-module-sdk';
import {
	loadPromotionReviewChanges,
	loadPromotionReviewIssues,
} from '@n8n/frontend-module-promotions';
import { defineAsyncComponent } from 'vue';

/**
 * Shell-hosted components that modules render but do not own — the counterpart to
 * `modals.manifest.ts` for the `componentRegistry` slots.
 *
 * Async on purpose: registering these eagerly would pull the owning feature into
 * the boot chunk (the project filter reaches the projects store and ProjectSharing's
 * design-system tree), which is exactly what a module renders a slot to avoid.
 */
export const registerComponentSlots = () => {
	componentRegistry.register(
		'workflow-diff',
		defineAsyncComponent(
			async () => await import('@/features/workflows/workflowDiff/WorkflowDiffSlot.vue'),
		),
	);

	componentRegistry.register(
		'workflow-diff-placeholder',
		defineAsyncComponent(
			async () => await import('@/features/workflows/workflowDiff/WorkflowDiffPlaceholder.vue'),
		),
	);

	componentRegistry.register(
		'code-diff',
		defineAsyncComponent(
			async () => await import('@/features/workflows/workflowDiff/NodeDiff.vue'),
		),
	);

	componentRegistry.register('promotion-changes', defineAsyncComponent(loadPromotionReviewChanges));
	componentRegistry.register('promotion-issues', defineAsyncComponent(loadPromotionReviewIssues));

	componentRegistry.register(
		'project-filter',
		defineAsyncComponent(
			async () => await import('@/features/collaboration/projects/components/ProjectFilter.vue'),
		),
	);

	componentRegistry.register(
		'project-header',
		defineAsyncComponent(
			async () => await import('@/features/collaboration/projects/components/ProjectHeader.vue'),
		),
	);

	componentRegistry.register(
		'insights-summary',
		defineAsyncComponent(
			async () =>
				await import('@/features/collaboration/projects/components/InsightsSummarySlot.vue'),
		),
	);

	componentRegistry.register(
		'resources-list-layout',
		defineAsyncComponent(
			async () => await import('@/app/components/layouts/ResourcesListLayout.vue'),
		),
	);

	componentRegistry.register(
		'node-type-icon',
		defineAsyncComponent(async () => await import('@/app/components/NodeIcon.vue')),
	);

	componentRegistry.register(
		'credential-type-icon',
		defineAsyncComponent(
			async () => await import('@/features/credentials/components/CredentialIcon.vue'),
		),
	);

	componentRegistry.register(
		'agent-modal-multi-step',
		defineAsyncComponent(
			async () => await import('@/features/agents/components/modals/AgentModalMultiStep.vue'),
		),
	);

	componentRegistry.register(
		'tools-connection-modal',
		defineAsyncComponent(
			async () => await import('@/features/shared/toolsConnection/ToolsConnectionModal.vue'),
		),
	);

	componentRegistry.register(
		'node-tool-settings',
		defineAsyncComponent(
			async () => await import('@/features/shared/toolConfig/NodeToolSettingsSlot.vue'),
		),
	);

	componentRegistry.register(
		'mcp-tool-permissions',
		defineAsyncComponent(
			async () => await import('@/features/shared/toolsConnection/McpToolPermissionsEditor.vue'),
		),
	);

	componentRegistry.register(
		'parameter-input-list',
		defineAsyncComponent(
			async () => await import('@/features/ndv/parameters/components/ParameterInputList.vue'),
		),
	);

	componentRegistry.register(
		'save-button',
		defineAsyncComponent(async () => await import('@/app/components/SaveButton.vue')),
	);

	componentRegistry.register(
		'assistant-usage',
		defineAsyncComponent(
			async () => await import('@/features/ai/instanceAi/components/usage/AssistantUsage.vue'),
		),
	);
};
