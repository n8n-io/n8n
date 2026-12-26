import type { TelemetryEventRegistry } from './define';
import { AGENTS_TELEMETRY } from './events/agents';
import { APPS_TELEMETRY } from './events/apps';
import { AUTH_TELEMETRY } from './events/auth';
import { CONTEXT_TELEMETRY } from './events/context';
import { CREDENTIALS_TELEMETRY } from './events/credentials';
import { CUSTOM_MCP_SERVERS_TELEMETRY } from './events/custom-mcp-servers';
import { CUSTOM_FIELDS_TELEMETRY } from './events/custom-fields';
import { EXECUTION_LIMITS_TELEMETRY } from './events/execution-limits';
import { EXPRESSIONS_TELEMETRY } from './events/expressions';
import { INSTANCE_TELEMETRY } from './events/instance';
import { INSTANCE_AI_TELEMETRY } from './events/instance-ai';
import { INTERNAL_API_TELEMETRY } from './events/internal-api';
import { MCP_TELEMETRY } from './events/mcp';
import { MICRO_SURVEYS_TELEMETRY } from './events/micro-surveys';
import { MIGRATION_REPORT_TELEMETRY } from './events/migration-report';
import { PLATFORM_TELEMETRY } from './events/platform';
import { POLICIES_TELEMETRY } from './events/policies';
import { PROMOTIONS_TELEMETRY } from './events/promotions';
import { PROVISIONING_TELEMETRY } from './events/provisioning';
import { PUBLIC_API_TELEMETRY } from './events/public-api';
import { SCIM_TELEMETRY } from './events/scim';
import { SELF_HEALING_TELEMETRY } from './events/self-healing';
import { SERVICE_ACCOUNTS_TELEMETRY } from './events/service-accounts';
import { SSO_TELEMETRY } from './events/sso';
import { TOKEN_EXCHANGE_TELEMETRY } from './events/token-exchange';
import { TRUSTED_SOURCES_TELEMETRY } from './events/trusted-sources';
import { TYPE_AVAILABILITY_POLICIES_TELEMETRY } from './events/type-availability-policies';
import { WORKFLOW_TELEMETRY } from './events/workflow';
import { WORKFLOW_REVIEWS_TELEMETRY } from './events/workflow-reviews';

export const TELEMETRY_EVENT = {
	PLATFORM: PLATFORM_TELEMETRY,
	POLICIES: POLICIES_TELEMETRY,
	PROMOTIONS: PROMOTIONS_TELEMETRY,
	PROVISIONING: PROVISIONING_TELEMETRY,
	AGENTS: AGENTS_TELEMETRY,
	APPS: APPS_TELEMETRY,
	AUTH: AUTH_TELEMETRY,
	CREDENTIALS: CREDENTIALS_TELEMETRY,
	CONTEXT: CONTEXT_TELEMETRY,
	CUSTOM_MCP_SERVERS: CUSTOM_MCP_SERVERS_TELEMETRY,
	CUSTOM_FIELDS: CUSTOM_FIELDS_TELEMETRY,
	EXECUTION_LIMITS: EXECUTION_LIMITS_TELEMETRY,
	EXPRESSIONS: EXPRESSIONS_TELEMETRY,
	INSTANCE: INSTANCE_TELEMETRY,
	INSTANCE_AI: INSTANCE_AI_TELEMETRY,
	INTERNAL_API: INTERNAL_API_TELEMETRY,
	MCP: MCP_TELEMETRY,
	MICRO_SURVEYS: MICRO_SURVEYS_TELEMETRY,
	MIGRATION_REPORT: MIGRATION_REPORT_TELEMETRY,
	PUBLIC_API: PUBLIC_API_TELEMETRY,
	SCIM: SCIM_TELEMETRY,
	SELF_HEALING: SELF_HEALING_TELEMETRY,
	SERVICE_ACCOUNTS: SERVICE_ACCOUNTS_TELEMETRY,
	SSO: SSO_TELEMETRY,
	TOKEN_EXCHANGE: TOKEN_EXCHANGE_TELEMETRY,
	TRUSTED_SOURCES: TRUSTED_SOURCES_TELEMETRY,
	TYPE_AVAILABILITY_POLICIES: TYPE_AVAILABILITY_POLICIES_TELEMETRY,
	WORKFLOW: WORKFLOW_TELEMETRY,
	WORKFLOW_REVIEWS: WORKFLOW_REVIEWS_TELEMETRY,
} satisfies TelemetryEventRegistry;
