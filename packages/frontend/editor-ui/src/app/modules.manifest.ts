import type { FrontendModuleDescription } from '@n8n/frontend-module-sdk';
import { DataTableModule } from '@/features/core/dataTable/module.descriptor';
import { MCPModule } from '@n8n/frontend-module-mcp/mcp.module';
import { ChatModule } from '@/features/ai/chatHub/module.descriptor';
import { InstanceAiModule } from '@/features/ai/instanceAi/module.descriptor';
import { AgentsModule } from '@/features/agents/module.descriptor';
import { InboxModule } from '@n8n/frontend-module-inbox/inbox.module';
import { InstanceRegistryModule } from '@n8n/frontend-module-instance-registry/instance-registry.module';
import { OtelModule } from '@n8n/frontend-module-otel/otel.module';
import { InsightsModule } from '@n8n/frontend-module-insights/insights.module';
import { PromotionsModule } from '@n8n/frontend-module-promotions/promotions.module';
import { ContextModule } from '@/features/settings/context/module.descriptor';
import { LogStreamingModule } from '@n8n/frontend-module-log-streaming/log-streaming.module';
import { TypeAvailabilityPoliciesModule } from '@n8n/frontend-module-type-availability-policies/type-availability-policies.module';
import { AppsModule } from '@n8n/frontend-module-apps/apps.module';
import { EngineV2Module } from '@n8n/frontend-module-engine-v2/engine-v2.module';
import { ExecutionLimitsModule } from '@n8n/frontend-module-execution-limits/execution-limits.module';
import { HtmlDisplayModeModule } from '@n8n/frontend-module-html-display-mode/html-display-mode.module';
import { McpServersModule } from '@n8n/frontend-module-mcp-servers/mcp-servers.module';
import { ApiKeysModule } from '@n8n/frontend-module-api-keys/api-keys.module';
import { RolesModule } from '@n8n/frontend-module-roles/roles.module';
import { ModelUsageModule } from '@n8n/frontend-module-model-usage/model-usage.module';

/**
 * The static list is the design, not a placeholder (design §9). n8n self-hosted
 * ships one artifact, and module availability is enforced by the backend — the
 * `licenseFlag` plus the `isModuleActive` route middleware — so a disabled
 * module's code on disk is inert bytes, not a leak. Fetching module bundles at
 * runtime would buy nothing and cost real failure modes: a chunk 404 after a
 * rolling deploy, a second vue/pinia instance, and boot ordering that races
 * `/rest/module-settings` against pre-mount route registration.
 *
 * Build-time per-module chunks are the open question, not runtime loading. Once
 * every descriptor is import-light, this array can become a static map of
 * dynamic imports and Vite emits one chunk per module. That is decided at
 * wave-2 exit, with bundle-analysis data.
 *
 * Add a module here through the scaffolder (`pnpm n8n-module-sdk create`).
 */
export const modules: FrontendModuleDescription[] = [
	DataTableModule,
	MCPModule,
	ChatModule,
	InstanceAiModule,
	AgentsModule,
	OtelModule,
	InboxModule,
	InstanceRegistryModule,
	InsightsModule,
	PromotionsModule,
	ContextModule,
	TypeAvailabilityPoliciesModule,
	LogStreamingModule,
	AppsModule,
	EngineV2Module,
	ExecutionLimitsModule,
	HtmlDisplayModeModule,
	McpServersModule,
	ApiKeysModule,
	RolesModule,
	ModelUsageModule,
];
