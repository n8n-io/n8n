// ---------------------------------------------------------------------------
// Lane setup — one authenticated n8n lane per --base-url (TRUST-261):
// login, MCP-registry seed, optional MCP build-user pool, and the pre-run
// workflow snapshot. Plus the end-of-run per-lane artifact cleanup.
// ---------------------------------------------------------------------------

import { instanceHealthy, type Lane } from './build-orchestrator';
import { cleanupLaneUsers, deleteTeamBuildProjects, LaneUserPool } from './lane-users';
import type { CliArgs } from '../cli/args';
import { N8nClient } from '../clients/n8n-client';
import { cleanupCredentials } from '../credentials/seeder';
import type { EvalLogger } from '../harness/logger';
import { cleanupPrebuiltWorkflows } from '../harness/prebuilt-workflows';
import { seedMcpRegistry } from '../mcp-registry/seeder';
import {
	snapshotDataTableIds,
	snapshotRootFolderIds,
	snapshotWorkflowIds,
} from '../outcome/workflow-discovery';

export async function setupLanes(args: CliArgs, logger: EvalLogger): Promise<Lane[]> {
	// One lane per base URL. The LangSmith path then uses a work-stealing
	// allocator (lane-allocator.ts) to dispatch builds across lanes; the direct
	// path partitions test cases statically per lane.
	const lanes: Lane[] = await Promise.all(
		args.baseUrls.map(async (baseUrl, idx) => {
			const tag =
				args.baseUrls.length > 1
					? ` [lane ${String(idx + 1)}/${String(args.baseUrls.length)}]`
					: '';
			const client = new N8nClient(baseUrl, { assistantRuntime: args.assistantRuntime });
			logger.info(`Authenticating with ${baseUrl}...${tag}`);
			await client.login(args.email, args.password);
			logger.success(`Authenticated${tag}`);
			const agents = client.assistantAgents();
			if (agents) {
				await agents.assertEnabled();
				logger.info(`Driving the Assistant agent on the Agents runtime${tag}`);
			}

			logger.info(`Seeding MCP registry...${tag}`);
			const mcpSeedResult = await seedMcpRegistry(client, logger);
			if (mcpSeedResult.seeded) {
				logger.info(`Seeded ${String(mcpSeedResult.count)} MCP registry server(s)${tag}`);
			} else {
				logger.info(`Skipped MCP registry seed (test endpoint unavailable)${tag}`);
			}

			// Each lane is a self-contained build+verify target — a workflow built
			// here is verified here, so N lanes parallelize the whole pipeline.
			if (args.buildViaMcp) {
				await client.enableMcpAccess();
			}
			const buildUserPool = new LaneUserPool(client);
			const teamBuildProjects = await client.canCreateTeamProjects();
			if (teamBuildProjects) {
				// The dispatcher runs one CLI per instance at a time, so any marked
				// project here is a crashed run's leftover.
				await deleteTeamBuildProjects(client, logger);
			} else {
				logger.warn(
					`No team projects on this instance: builds run in a member's personal project, so n8n hides execution output from the agent${tag}`,
				);
			}

			// Independent reads of one instance, so they run together.
			const [preRunWorkflowIds, preRunDataTableIds, preRunFolderIds] = await Promise.all([
				snapshotWorkflowIds(client),
				snapshotDataTableIds(client),
				snapshotRootFolderIds(client),
			]);
			const claimedWorkflowIds = new Set<string>();
			const createdCredentialIds = new Set<string>();
			const workflowIdsToDelete = new Set<string>();
			return {
				client,
				baseUrl,
				preRunWorkflowIds,
				preRunDataTableIds,
				preRunFolderIds,
				claimedWorkflowIds,
				createdCredentialIds,
				workflowIdsToDelete,
				buildUserPool,
				teamBuildProjects,
			};
		}),
	);

	return lanes;
}

/** Per-lane cleanup: each lane only holds the workflows built/fetched on it,
 *  so delete them via that lane's own client (multi-lane MCP builds spread
 *  workflows across lanes; a single-lane cleanup would 404 on the rest).
 *  A lane that does not respond is skipped: each delete would wait for the full
 *  request timeout. */
export async function cleanupLanes(
	lanes: Lane[],
	cleanup: { workflows: boolean; buildUsers: boolean },
	logger: EvalLogger,
): Promise<void> {
	await Promise.all(
		lanes.map(async (lane) => {
			if (!(await instanceHealthy(lane.baseUrl))) {
				logger.warn(`Skipped cleanup of ${lane.baseUrl}: the instance does not respond`);
				return;
			}
			if (cleanup.workflows && lane.workflowIdsToDelete.size > 0) {
				await cleanupPrebuiltWorkflows(lane.client, lane.workflowIdsToDelete, logger);
			}
			await cleanupCredentials(lane.client, [...lane.createdCredentialIds]).catch(() => {});
			// Deleting a user deletes their remaining data, so keep the build
			// users when workflows are kept.
			if (cleanup.buildUsers && lane.buildUserPool) {
				await cleanupLaneUsers(lane.client, lane.buildUserPool, logger);
			}
			if (cleanup.buildUsers && lane.teamBuildProjects) {
				await deleteTeamBuildProjects(lane.client, logger);
			}
		}),
	);
}
