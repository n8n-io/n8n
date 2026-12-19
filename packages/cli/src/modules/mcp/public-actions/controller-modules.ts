import type { ModuleName } from '@n8n/backend-common';
import type { Constructable } from '@n8n/di';

import { AgentsPublicController } from '@/public-api/v1/controllers/agents.public.controller';
import { CommunityPackagesPublicController } from '@/public-api/v1/controllers/community-packages.public.controller';
import { CredentialTypePoliciesPublicController } from '@/public-api/v1/controllers/credential-type-policies.public.controller';
import { DataTablesPublicController } from '@/public-api/v1/controllers/data-tables.public.controller';
import { ExecutionLimitPoliciesPublicController } from '@/public-api/v1/controllers/execution-limit-policies.public.controller';
import { ExecutionLimitsPublicController } from '@/public-api/v1/controllers/execution-limits.public.controller';
import { InsightsPublicController } from '@/public-api/v1/controllers/insights.public.controller';
import { LdapPublicController } from '@/public-api/v1/controllers/ldap.public.controller';
import { LogStreamingPublicController } from '@/public-api/v1/controllers/log-streaming.public.controller';
import { NodeTypePoliciesPublicController } from '@/public-api/v1/controllers/node-type-policies.public.controller';
import { PromotionsPublicController } from '@/public-api/v1/controllers/promotions.public.controller';
import { RoleMappingRulesPublicController } from '@/public-api/v1/controllers/role-mapping-rules.public.controller';
import { SourceControlPublicController } from '@/public-api/v1/controllers/source-control.public.controller';
import { SsoOidcPublicController } from '@/public-api/v1/controllers/sso-oidc.public.controller';
import { SamlSsoPublicController } from '@/public-api/v1/controllers/sso-saml.public.controller';

// Public API controllers register even when their module is off. A single controller can
// use several scope families, for example dataTable, dataTableColumn and dataTableRow.
export const controllerModules: ReadonlyMap<Constructable, ModuleName> = new Map<
	Constructable,
	ModuleName
>([
	[AgentsPublicController, 'agents'],
	[CommunityPackagesPublicController, 'community-packages'],
	[CredentialTypePoliciesPublicController, 'type-availability-policies'],
	[DataTablesPublicController, 'data-table'],
	[ExecutionLimitPoliciesPublicController, 'execution-limits'],
	[ExecutionLimitsPublicController, 'execution-limits'],
	[InsightsPublicController, 'insights'],
	[LdapPublicController, 'ldap'],
	[LogStreamingPublicController, 'log-streaming'],
	[NodeTypePoliciesPublicController, 'type-availability-policies'],
	[PromotionsPublicController, 'promotions'],
	[RoleMappingRulesPublicController, 'provisioning'],
	[SourceControlPublicController, 'source-control'],
	[SsoOidcPublicController, 'sso-oidc'],
	[SamlSsoPublicController, 'sso-saml'],
]);
