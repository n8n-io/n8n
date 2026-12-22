import type { CredentialPayload } from '@n8n/backend-test-utils';
import type { BooleanLicenseFeature, NumericLicenseFeature } from '@n8n/constants';
import type { CredentialsEntity, Project, User, ICredentialsDb } from '@n8n/db';
import type { Application } from 'express';
import type { Server } from 'http';
import type TestAgent from 'supertest/lib/agent';

import type { LicenseMocker } from './license';

type EndpointGroup =
	| 'activeWorkflows'
	| 'health'
	| 'me'
	| 'users'
	| 'auth'
	| 'oauth1'
	| 'oauth2'
	| 'oauth-server'
	| 'jwks'
	| 'owner'
	| 'passwordReset'
	| 'changeEmail'
	| 'credentials'
	| 'workflows'
	| 'publicApi'
	| 'community-packages'
	| 'ldap'
	| 'saml'
	| 'oidc'
	| 'otel'
	| 'sourceControl'
	| 'eventBus'
	| 'license'
	| 'variables'
	| 'ai-preferences'
	| 'instance-ai'
	| 'annotationTags'
	| 'tags'
	| 'externalSecrets'
	| 'mfa'
	| 'metrics'
	| 'executions'
	| 'workflowHistory'
	| 'binaryData'
	| 'invitations'
	| 'debug'
	| 'project'
	| 'role'
	| 'roleMappingRule'
	| 'provisioning'
	| 'dynamic-node-parameters'
	| 'apiKeys'
	| 'evaluation'
	| 'ai'
	| 'folder'
	| 'insights'
	| 'module-settings'
	| 'promotions'
	| 'security-settings'
	| 'public-api-rate-limit-settings'
	| 'data-table'
	| 'third-party-licenses'
	| 'mcp'
	| 'workflowDependencies'
	| 'trusted-sources'
	| 'service-accounts'
	| 'encryption-keys'
	| 'workflow-reviews'
	| 'test-webhooks'
	| 'type-availability-policies'
	| 'execution-limits'
	| 'mcp-servers'
	| 'custom-fields';

type ModuleName =
	| 'inbox'
	| 'insights'
	| 'external-secrets'
	| 'community-packages'
	| 'data-table'
	| 'instance-ai'
	| 'mcp'
	// Experiment cleanup (175_surface_mcp_to_trial_users_v2)
	| 'mcp-discovery'
	// EOF Experiment cleanup
	| 'oauth-jwe'
	| 'oauth-server'
	| 'dynamic-credentials'
	| 'log-streaming'
	| 'ldap'
	| 'redaction'
	| 'source-control'
	| 'promotions'
	| 'n8n-packages'
	| 'token-exchange'
	| 'policy-infrastructure'
	| 'workflow-reviews'
	| 'type-availability-policies'
	| 'inbound-auth-core'
	| 'service-accounts'
	| 'mcp-servers'
	| 'scim'
	| 'skills'
	| 'execution-ledger'
	| 'execution-limits'
	| 'custom-fields';

export interface SetupProps {
	endpointGroups?: EndpointGroup[];
	enabledFeatures?: BooleanLicenseFeature[];
	quotas?: Partial<{ [K in NumericLicenseFeature]: number }>;
	modules?: ModuleName[];
	/** Override the default test timeout (ms) for the shared `beforeAll` setup hook. */
	setupTimeout?: number;
	/** Reuse the bound HTTP server across agents. */
	reuseServer?: boolean;
}

export type SuperAgentTest = TestAgent;

export interface TestServer {
	app: Application;
	httpServer: Server;
	authAgentFor: (user: User) => TestAgent;
	publicApiAgentFor: (user: User) => TestAgent;
	publicApiAgentWithApiKey: (apiKey: string) => TestAgent;
	publicApiAgentWithoutApiKey: () => TestAgent;
	publicApiAgentWithCookie: (user: User) => TestAgent;
	authlessAgent: TestAgent;
	restlessAgent: TestAgent;
	license: LicenseMocker;
}

export type SaveCredentialFunction = (
	credentialPayload: CredentialPayload,
	options: { user: User } | { project: Project },
) => Promise<CredentialsEntity & ICredentialsDb>;
