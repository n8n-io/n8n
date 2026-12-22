import type { TelemetryProxy, UrlService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { isRecord } from '@n8n/utils/is-record';
import { lazyImport } from '@n8n/utils/lazy-import';
import { sleep } from '@n8n/utils/sleep';
import type { INode, INodeTypes } from 'n8n-workflow';
import z from 'zod';

import type { WorkflowFinderService } from '@/workflows/workflow-finder.service';

import { MCP_SETUP_CREDENTIALS_TOOL_NAME, USER_CALLED_MCP_TOOL_EVENT } from '../mcp.constants';
import type {
	ToolDefinition,
	ToolHandlerResult,
	UserCalledMCPToolEventPayload,
} from '../mcp.types';
import { trackAndReturnToolError } from './tool-error.utils';
import {
	findMissingCredentials,
	getConnectUrl,
	missingCredentialSchema,
	type CredentialSetupInfo,
	type MissingCredential,
} from './workflow-builder/missing-credentials';
import { getMcpWorkflow } from './workflow-validation.utils';

/** The key of the one input request, read back from the retry's `inputResponses`. */
const CONNECT_KEY = 'connect';

/**
 * How long the retry waits for the user to finish on the connect page. Claude can limit the whole
 * tool call to about 90 seconds, and that includes the time that the user needed to answer.
 */
const WAIT_TIMEOUT_MS = 10_000;
const WAIT_INTERVAL_MS = 1_500;

const inputSchema = {
	workflowId: z.string().describe('The ID of the workflow that needs credentials'),
} satisfies z.ZodRawShape;

const outputSchema = {
	status: z
		.enum(['connected', 'pending', 'declined'])
		.optional()
		.describe(
			'`connected`: every node has its credential. `pending`: the user has not finished. `declined`: the user refused the request.',
		),
	workflowId: z.string().optional(),
	connectUrl: z.string().optional().describe('The n8n page where the user connects the accounts'),
	missingCredentials: z.array(missingCredentialSchema).optional(),
	connectedAccounts: z
		.array(
			z.object({
				credentialType: z.string(),
				credentialId: z.string(),
				account: z
					.string()
					.optional()
					.describe(
						'The account that signed in, as the service names it: a login or a user ID. For Slack OAuth it is the Slack user ID. Absent when the service does not give it, or gives an email address.',
					),
			}),
		)
		.optional()
		.describe('The accounts that the workflow uses'),
	nextStep: z.string().optional().describe('What to do now'),
	error: z.string().optional(),
} satisfies z.ZodRawShape;

type Output = z.output<z.ZodObject<typeof outputSchema>>;

/** The slice of the SDK's handler context this tool reads. */
type HandlerContext = {
	mcpReq?: {
		envelope?: Record<string, unknown>;
		inputResponses?: Record<string, unknown>;
	};
};

export type SetupCredentialsToolOptions = {
	/** Reads which account a credential signs in as. Absent when the grant cannot read credentials. */
	readAccount?: (credentialId: string) => Promise<string | undefined>;
	/** Tells whether the sign-in of a credential is complete. Without it, an ID is enough. */
	isConnected?: (credentialId: string) => Promise<boolean>;
	waitTimeoutMs?: number;
	waitIntervalMs?: number;
};

/** A client names each mode it supports. A bare `elicitation: {}` means forms only. */
function supportsUrlElicitation(capabilities: unknown): boolean {
	const elicitation = isRecord(capabilities) ? capabilities.elicitation : undefined;
	return isRecord(elicitation) && 'url' in elicitation;
}

/** One entry for each stored credential that an enabled node uses. */
function listAssignedCredentials(nodes: INode[]) {
	const typesById = new Map<string, string>();
	for (const node of nodes) {
		if (node.disabled) continue;
		for (const [credentialType, { id }] of Object.entries(node.credentials ?? {})) {
			if (id) typesById.set(id, credentialType);
		}
	}
	return [...typesById].map(([credentialId, credentialType]) => ({ credentialId, credentialType }));
}

/** Names the services for the user, for example "Google Calendar" and not "... OAuth2 API". */
const listNames = (missing: MissingCredential[]) =>
	[
		...new Set(missing.map(({ displayName }) => displayName.replace(/( OAuth\d?)?( API)?$/i, ''))),
	].join(', ');

/**
 * Sends the user to one n8n page that connects every credential a workflow still needs.
 *
 * The page saves the credentials and attaches them to the nodes, so this tool only reads the
 * workflow. Secrets never pass through the MCP client. A client that supports link requests
 * shows the page as a card and then retries this call (protocol revision 2026-07-28). Any other
 * client gets the same link as text.
 */
export const createSetupCredentialsTool = (
	user: User,
	workflowFinderService: WorkflowFinderService,
	nodeTypes: INodeTypes,
	urlService: UrlService,
	telemetry: TelemetryProxy,
	credentialSetup: CredentialSetupInfo,
	{
		readAccount,
		isConnected = async () => true,
		waitTimeoutMs = WAIT_TIMEOUT_MS,
		waitIntervalMs = WAIT_INTERVAL_MS,
	}: SetupCredentialsToolOptions = {},
): ToolDefinition<typeof inputSchema, ToolHandlerResult> => ({
	name: MCP_SETUP_CREDENTIALS_TOOL_NAME,
	config: {
		description:
			'Lets the user connect every account that a workflow still needs, on one n8n page. Call this directly after a create or update result lists missingCredentials, before you give the user manual setup steps. Never ask the user for passwords, API keys or tokens in the chat. The request can expire while the user is still on the page, and the page continues to work. If the result is pending or the request gets no answer, share connectUrl, ask the user to say when they are done, then call this tool again. Until then, do not give manual setup steps or ask for account IDs.',
		inputSchema,
		outputSchema,
		annotations: {
			title: 'Set Up Credentials',
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
	},
	handler: async ({ workflowId }, extra) => {
		const { inputRequired, inputResponse, CLIENT_CAPABILITIES_META_KEY } = await lazyImport<
			typeof import('@modelcontextprotocol/server')
		>(async () => await import('@modelcontextprotocol/server'));

		const ctx = (extra ?? {}) as HandlerContext;
		const canOpenLink = supportsUrlElicitation(
			ctx.mcpReq?.envelope?.[CLIENT_CAPABILITIES_META_KEY],
		);
		const answer = inputResponse(ctx.mcpReq?.inputResponses, CONNECT_KEY);
		const action = answer.kind === 'elicit' ? answer.action : undefined;

		const telemetryPayload: UserCalledMCPToolEventPayload = {
			user_id: user.id,
			tool_name: MCP_SETUP_CREDENTIALS_TOOL_NAME,
			parameters: { workflowId, can_open_link: canOpenLink, answer: action ?? 'none' },
		};

		// Each poll skips the credentials that a previous poll found connected.
		const connectedIds = new Set<string>();
		const readMissing = async () => {
			const workflow = await getMcpWorkflow(
				workflowId,
				user,
				['workflow:update'],
				workflowFinderService,
			);
			const unfinishedIds = new Set<string>();
			await Promise.all(
				listAssignedCredentials(workflow.nodes).map(async ({ credentialId }) => {
					if (connectedIds.has(credentialId)) return;
					const isFinished = await isConnected(credentialId);
					(isFinished ? connectedIds : unfinishedIds).add(credentialId);
				}),
			);
			return {
				name: workflow.name,
				nodes: workflow.nodes,
				missing: findMissingCredentials(workflow.nodes, nodeTypes, credentialSetup, unfinishedIds),
			};
		};

		const done = (output: Output): ToolHandlerResult => {
			telemetryPayload.results = {
				success: true,
				data: {
					status: output.status,
					missing_types: output.missingCredentials?.map(({ credentialType }) => credentialType),
				},
			};
			telemetry.track(USER_CALLED_MCP_TOOL_EVENT, telemetryPayload);
			return {
				content: [{ type: 'text', text: JSON.stringify(output) }],
				structuredContent: output,
			};
		};

		try {
			let { name, nodes, missing } = await readMissing();

			// Accept means that the user opened the page, not that they finished there.
			if (action === 'accept') {
				const deadline = Date.now() + waitTimeoutMs;
				while (missing.length > 0 && Date.now() < deadline) {
					await sleep(waitIntervalMs);
					({ name, nodes, missing } = await readMissing());
				}
			}

			if (missing.length === 0) {
				const connectedAccounts = readAccount
					? await Promise.all(
							listAssignedCredentials(nodes).map(async (assigned) => ({
								...assigned,
								account: await readAccount(assigned.credentialId),
							})),
						)
					: undefined;
				return done({
					status: 'connected',
					workflowId,
					missingCredentials: [],
					connectedAccounts,
					nextStep:
						'Every node has its credential. Now replace each placeholder in the workflow. When the user means themself ("send me"), use `account` from connectedAccounts. For other values, such as a channel, look them up with explore_node_resources. If you still cannot tell, ask the user a short question with the likely options, and do not send them to the editor to fill in a value. Then test the workflow with test_workflow, which uses sample data. A real run uses the accounts of the user, so ask before you call execute_workflow or publish the workflow.',
				});
			}

			const connectUrl = getConnectUrl(urlService.getInstanceBaseUrl(), workflowId, user.id);

			// A client also sends `cancel` when the request times out, and the user can still be on the
			// page then. Only `decline` is a refusal.
			if (action === 'decline') {
				return done({
					status: 'declined',
					workflowId,
					connectUrl,
					missingCredentials: missing,
					nextStep:
						'The user refused the request. Do not call this tool again unless they ask. Tell them that they can connect the accounts later at connectUrl.',
				});
			}

			if (canOpenLink && action === undefined) {
				// The outcome is recorded when the client retries the call.
				return inputRequired({
					inputRequests: {
						[CONNECT_KEY]: inputRequired.elicitUrl({
							message: `Connect ${listNames(missing)} to finish "${name}". You sign in on your n8n instance, and the accounts are added to the workflow for you.`,
							url: connectUrl,
						}),
					},
				});
			}

			return done({
				status: 'pending',
				workflowId,
				connectUrl,
				missingCredentials: missing,
				nextStep: `Give the user this link to connect ${listNames(missing)}: ${connectUrl} When they say that they are done, call ${MCP_SETUP_CREDENTIALS_TOOL_NAME} again.`,
			});
		} catch (error) {
			return trackAndReturnToolError(telemetry, telemetryPayload, error, (message) => ({
				error: message,
			}));
		}
	},
});
