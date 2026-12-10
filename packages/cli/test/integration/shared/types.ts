import type { CredentialPayload } from '@n8n/backend-test-utils';
import type { BooleanLicenseFeature, NumericLicenseFeature } from '@n8n/constants';
import type { CredentialsEntity, Project, User, ICredentialsDb } from '@n8n/db';
import type { Application } from 'express';
import type { Server } from 'http';
import type TestAgent from 'supertest/lib/agent';

import type { LicenseMocker } from './license';

export interface EndpointGroupContext {
	app: Application;
	testServer: TestServer;
}

/**
 * Loads one endpoint group into a test server.
 * Keep each loader in its own file under `endpoint-groups/` with no barrel index
 * so `vitest related` only selects integration tests that mount the changed group.
 */
export type EndpointGroupLoader = (ctx: EndpointGroupContext) => Promise<void> | void;

type ModuleName =
	| 'inbox'
	| 'insights'
	| 'external-secrets'
	| 'community-packages'
	| 'data-table'
	| 'instance-ai'
	| 'mcp'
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
	| 'execution-limits';

export interface SetupProps {
	endpointGroups?: EndpointGroupLoader[];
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
