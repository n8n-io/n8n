import type { Project } from '@n8n/db';
import { request, type APIResponse } from '@playwright/test';
import { nanoid } from 'nanoid';

import { test as base, expect } from '../../../fixtures/base';
import { ApiHelpers } from '../../../services/api-helper';
import { TestError } from '../../../Types';
import {
	INTERNAL_SOURCE_ID,
	expectInsufficientScope,
	type PublishedTrigger,
} from '../inbound-auth/fixtures';

/**
 * Shared setup for the service account suite. A service account logs in at
 * n8n's own OAuth server, so every token comes from the built-in trusted source.
 */

// n8n registers the routes of both flags at boot, so a test cannot switch them on.
const REQUIRED_FLAGS = [
	'N8N_ENV_FEAT_SERVICE_ACCOUNTS',
	'N8N_ENV_FEAT_TRUSTED_SOURCES_API_ENABLED',
];

/** One service account as a spec sees it. */
export interface ServiceAccountUnderTest {
	id: string;
	/** Logs the account in and returns an access token for the resource. */
	tokenFor(resource: string, scope?: string): Promise<string>;
}

type ServiceAccountWorkerFixtures = {
	suiteSetup: { enabled: boolean };
};

type ServiceAccountFixtures = {
	featureGuard: undefined;
	/**
	 * No session. Every surface call goes through it: a session cookie would
	 * authenticate the Public API before the bearer token does.
	 */
	caller: ApiHelpers;
	/** `caller` for one main, past the load balancer. */
	callerForMain: (mainIndex: number) => Promise<ApiHelpers>;
	/** A new account with the member role and one credential. */
	serviceAccount: ServiceAccountUnderTest;
	/** A new team project of the owner. The account is not a member. */
	teamProject: Project;
};

export const test = base.extend<ServiceAccountFixtures, ServiceAccountWorkerFixtures>({
	suiteSetup: [
		async ({ environment, backendUrl }, use) => {
			const context = await request.newContext({ baseURL: backendUrl });
			let enabled = true;
			try {
				const owner = new ApiHelpers(context);
				await owner.signin('owner');
				// A local run attaches to an instance that the capability cannot configure.
				if (!environment.stack) {
					const { data: flags } = await owner.getEnvFeatureFlags();
					enabled = REQUIRED_FLAGS.every((flag) => flags[flag] === 'true');
				}
				if (enabled) {
					// Instance MCP and the OAuth endpoints of the built-in source need MCP access.
					await owner.setMcpAccess(true);
					// n8n checks the built-in source once at boot, in the background, and every
					// surface refuses it until a check passes.
					await owner.trustedSources.waitUntilHealthy(INTERNAL_SOURCE_ID);
				}
			} finally {
				await context.dispose();
			}
			await use({ enabled });
		},
		// Discovery can wait for a scheduled run (see waitUntilHealthy), so allow more than one test's time.
		{ scope: 'worker', auto: true, timeout: 120_000 },
	],

	featureGuard: [
		async ({ suiteSetup }, use, testInfo) => {
			testInfo.skip(
				!suiteSetup.enabled,
				`This instance does not have ${REQUIRED_FLAGS.join(' and ')} set`,
			);
			await use(undefined);
		},
		{ auto: true },
	],

	caller: async ({ api, backendUrl }, use) => {
		const context = await request.newContext({ baseURL: backendUrl });
		await use(new ApiHelpers(context, api.options));
		await context.dispose();
	},

	callerForMain: async ({ api, mainUrls }, use) => {
		await using contexts = new AsyncDisposableStack();
		await use(async (mainIndex) => {
			const url = mainUrls[mainIndex];
			if (!url) {
				throw new TestError(`No main ${mainIndex}. This stack has ${mainUrls.length} mains.`);
			}
			const context = contexts.use(await request.newContext({ baseURL: url }));
			return new ApiHelpers(context, api.options);
		});
	},

	serviceAccount: async ({ api, caller }, use) => {
		const account = await api.serviceAccounts.create(`Service account ${nanoid()}`);
		try {
			const { clientId, clientSecret } = await api.serviceAccounts.createCredential(
				account.id,
				'e2e',
			);
			await use({
				id: account.id,
				tokenFor: async (resource, scope) =>
					await caller.serviceAccounts.requestToken({ clientId, clientSecret, resource, scope }),
			});
		} finally {
			// A trace records the secret, and the secret does not expire. The delete makes it invalid.
			await api.serviceAccounts.delete(account.id);
		}
	},

	teamProject: async ({ api }, use) => {
		// The viewer role is not in the license state that every test starts with.
		await api.enableFeature('projectRole:viewer');
		const project = await api.projects.createProject('Service account');
		await use(project);
		// The delete also removes the workflows of the project. n8n refuses it while a
		// workflow that the test unpublished is still in that step, so try again.
		await expect(async () => await api.projects.deleteProject(project.id)).toPass({
			timeout: 20_000,
		});
	},
});

export { expect };

/** A 401 for a valid token that was requested for another resource. */
export function expectAudienceMismatch(response: APIResponse): void {
	expect(response.status()).toBe(401);
	// The Public API joins the challenges of all its strategies, so match a part.
	const challenge = response.headers()['www-authenticate'];
	expect(challenge).toContain('error="invalid_token"');
	expect(challenge).toContain('error_description="audience-mismatch"');
}

/**
 * Checks that the project role of the account decides if a trigger runs.
 * All steps use one token.
 * 1. With no access, the trigger refuses the account.
 * 2. As a viewer, the trigger refuses the account.
 * 3. As an editor, the account runs the workflow.
 * 4. After the removal from the project, the trigger refuses the account again.
 */
export async function expectProjectRoleGate(
	api: ApiHelpers,
	account: ServiceAccountUnderTest,
	projectId: string,
	trigger: PublishedTrigger,
	calls: {
		/** Calls the trigger so that the workflow runs, and checks the answer. */
		run: (headers: Record<string, string>) => Promise<void>;
		/** Sends one request that the trigger must refuse, and returns the answer. */
		send: (headers: Record<string, string>) => Promise<APIResponse>;
	},
): Promise<void> {
	const headers = { Authorization: `Bearer ${await account.tokenFor(trigger.resource)}` };
	const executionStatuses = async () =>
		(await api.workflows.getExecutions(trigger.workflowId)).map(({ status }) => status);

	expectInsufficientScope(await calls.send(headers));

	// A viewer can read the workflow and cannot execute it.
	await api.projects.addUserToProject(projectId, account.id, 'project:viewer');
	expectInsufficientScope(await calls.send(headers));

	await api.projects.changeUserRoleInProject(projectId, account.id, 'project:editor');
	await calls.run(headers);
	// Wait for the end of the run. The last step expects this one execution and no other.
	await expect.poll(executionStatuses, { timeout: 20_000 }).toEqual(['success']);

	await api.projects.removeUserFromProject(projectId, account.id);
	expectInsufficientScope(await calls.send(headers));
	expect(await executionStatuses()).toEqual(['success']);
}
