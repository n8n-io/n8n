import { MAX_PINNED_DATA_SIZE, MAX_WORKFLOW_SIZE, MAX_EXPECTED_REQUEST_SIZE } from '@n8n/api-types';
import { chunkIds, CredentialsRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import {
	collectSubWorkflowOutput,
	escalateSubWorkflowRedaction,
	getLastExecutedNodeData,
	Workflow,
	dropInvalidWorkflowGroups,
	formatWorkflowStructureIssuePath,
	GROUP_DESCRIPTION_MAX_LENGTH,
	isSafeObjectProperty,
	isTerminalExecutionStatus,
	makeGetNodeTypeForGrouping,
	normalizeGroupDescription,
	resolveNodeWebhookId,
	resolveVariables,
	safeParseWorkflowStructure,
	summarizeDynamicCredentialsUsage,
	summarizeSubWorkflowRedaction,
	validateWorkflowGroups,
	type IDataObject,
	type INodeCredentialsDetails,
	type INodeTypes,
	type IRun,
	type ITaskData,
	type IWorkflowBase,
	type IWorkflowSettings,
	type RelatedExecution,
	type GetNodeTypeForGrouping,
	type NodeGroupRuleOptions,
	type WorkflowStructureIssue,
} from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { BadRequestError, ConflictError, UnexpectedError } from '@n8n/errors';
import { VariablesService } from '@/environments.ee/variables/variables.service.ee';
import { ExecutionPersistence } from '@/executions/execution-persistence';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { NodeTypes } from '@/node-types';

import { OwnershipService } from './services/ownership.service';

export { dropInvalidWorkflowGroups, makeGetNodeTypeForGrouping };
export { getLastExecutedNodeData, getLastExecutedNodeRuns } from 'n8n-workflow';

/**
 * Validates that pinned data does not exceed size limits.
 * (Backend counterpart of the frontend's `usePinnedData.isValidSize()`).
 * Check 1: pinData alone must not exceed MAX_PINNED_DATA_SIZE (12 MB).
 * Check 2: workflow (without pinData) + pinData must not exceed MAX_WORKFLOW_SIZE - MAX_EXPECTED_REQUEST_SIZE (~16 MB - 2 KB).
 */
export function validatePinDataSize(workflow: IWorkflowBase): void {
	if (!workflow.pinData) return;

	const pinDataStr = JSON.stringify(workflow.pinData);
	const pinDataSize = Buffer.byteLength(pinDataStr, 'utf8');

	if (pinDataSize > MAX_PINNED_DATA_SIZE) {
		throw new BadRequestError(
			`Pinned data exceeds the maximum allowed size of ${MAX_PINNED_DATA_SIZE / (1024 * 1024)} MB`,
		);
	}

	const { pinData: _, ...workflowWithoutPinData } = workflow;
	const workflowSize =
		Buffer.byteLength(JSON.stringify(workflowWithoutPinData), 'utf8') + pinDataSize;
	const limit = MAX_WORKFLOW_SIZE - MAX_EXPECTED_REQUEST_SIZE;
	if (workflowSize > limit) {
		const limitMB = Math.floor(limit / (1024 * 1024));
		throw new BadRequestError(
			`Workflow with pinned data exceeds the maximum allowed size of ${limitMB} MB`,
		);
	}
}

/**
 * Set node ids if not already set
 */
export function addNodeIds(workflow: IWorkflowBase) {
	const { nodes } = workflow;
	if (!nodes) return;

	nodes.forEach((node) => {
		if (!node.id) {
			node.id = uuid();
		}
	});
}

/**
 * Assign webhookId to any webhook node that is missing one.
 * The UI does this on the frontend when adding nodes to the canvas,
 * but workflows created via the API skip that step.
 */
export function resolveNodeWebhookIds(workflow: IWorkflowBase, nodeTypes: INodeTypes) {
	const { nodes } = workflow;
	if (!nodes) return;

	for (const node of nodes) {
		try {
			const nodeType = nodeTypes.getByNameAndVersion(node.type, node.typeVersion);
			resolveNodeWebhookId(node, nodeType.description);
		} catch {
			// node type not found, skip
		}
	}
}

/**
 * Validates nodeGroups on the save path, rejecting with a `BadRequestError`.
 *
 * The rules and messages live in `validateWorkflowGroups` (n8n-workflow), the
 * single source of truth shared with validate-time surfaces; this wrapper throws
 * the first violation, preserving the historical throw-on-first behavior. See
 * that function for the basic-vs-full checks contract (`getNodeType: null` runs
 * basic checks only, e.g. a git import, so legacy-invalid groups don't block
 * the import).
 *
 * Note for frontend: Must be called after `addNodeIds` since nodes created via the API
 * may not have IDs until that step assigns them.
 */
export function validateWorkflowNodeGroups(
	workflow: Pick<IWorkflowBase, 'nodes' | 'nodeGroups'> & {
		connections?: IWorkflowBase['connections'];
	},
	getNodeType: GetNodeTypeForGrouping | null,
	rules: NodeGroupRuleOptions = {},
) {
	const result = validateWorkflowGroups({
		nodes: workflow.nodes,
		connectionsBySourceNode: workflow.connections,
		nodeGroups: workflow.nodeGroups,
		getNodeType,
		...rules,
	});

	if (!result.valid) {
		throw new BadRequestError(result.violations[0].message);
	}
}

/**
 * Normalizes group descriptions on import, mutating in place.
 *
 * Authoring paths (internal REST + public API) reject invalid or over-cap
 * descriptions via their DTOs. Import paths accept arbitrary JSON, so instead of
 * rejecting they drop non-string descriptions and truncate over-long ones —
 * keeping the import lenient while honouring the plain-text, capped contract.
 * Returns a warning per adjusted group so callers can surface it.
 */
export function sanitizeNodeGroupDescriptions(
	workflow: Pick<IWorkflowBase, 'nodeGroups'>,
): string[] {
	const warnings: string[] = [];
	for (const group of workflow.nodeGroups ?? []) {
		// Imported JSON is untyped at runtime despite the `string` contract.
		const original: unknown = group.description;
		if (original === undefined) continue;

		const normalized = normalizeGroupDescription(original);
		if (normalized === original) continue;

		if (normalized === undefined) {
			delete group.description;
			if (typeof original !== 'string') {
				warnings.push(`Group "${group.name}" description was not plain text and was removed.`);
			}
		} else {
			group.description = normalized;
			warnings.push(
				`Group "${group.name}" description exceeded ${GROUP_DESCRIPTION_MAX_LENGTH} characters and was truncated.`,
			);
		}
	}
	return warnings;
}

/**
 * BadRequestError thrown by validateWorkflowStructure when a workflow fails
 * structural Zod / graph validation. Carries the original WorkflowStructureIssue[]
 * so downstream consumers (e.g. Instance AI workflow build tooling) can build
 * rich diagnostics — node JSON at the offending path, value at the path, and a
 * full nodes[] name map — without reparsing the flattened message string.
 *
 * The status code (400) and `Workflow structure is invalid. <details>` message
 * are unchanged from before this class existed, so REST clients are unaffected.
 */
export class WorkflowStructureBadRequestError extends BadRequestError {
	constructor(
		message: string,
		readonly issues: WorkflowStructureIssue[],
	) {
		super(message);
	}
}

export function validateWorkflowStructure(workflow: Pick<IWorkflowBase, 'nodes' | 'connections'>) {
	const result = safeParseWorkflowStructure(workflow);

	if (result.success) return;

	const details = result.issues
		.map(({ path, message, code }) => {
			const formattedPath = Array.isArray(path)
				? formatWorkflowStructureIssuePath(path)
				: 'workflow';

			return `${formattedPath} (${code}): ${message}`;
		})
		.join('; ');

	throw new WorkflowStructureBadRequestError(
		`Workflow structure is invalid. ${details}`,
		result.issues,
	);
}

/**
 * Removes default values from workflow settings to avoid storing them in the database.
 * Returns a new settings object without mutating the original.
 *
 * @param settings - The workflow settings to clean
 * @param defaultExecutionTimeout - The default execution timeout from global config
 * @returns A new settings object with default values removed
 */
export function removeDefaultValues(
	settings: IWorkflowSettings,
	defaultExecutionTimeout: number,
): IWorkflowSettings {
	const cleanedSettings = { ...settings };

	// Remove settings that are set to 'DEFAULT'
	const keysAllowingDefault = [
		'errorWorkflow',
		'timezone',
		'saveDataErrorExecution',
		'saveDataSuccessExecution',
		'saveManualExecutions',
		'saveExecutionProgress',
	] as const;

	for (const key of keysAllowingDefault) {
		if (cleanedSettings[key] === 'DEFAULT') {
			delete cleanedSettings[key];
		}
	}

	// Remove executionTimeout if it matches the default
	if (cleanedSettings.executionTimeout === defaultExecutionTimeout) {
		delete cleanedSettings.executionTimeout;
	}

	// Remove credentialResolverId if it was cleared (empty string from UI clear action)
	if (!cleanedSettings.credentialResolverId) {
		delete cleanedSettings.credentialResolverId;
	}

	// Remove redactCallerExecutions if it is on, because an unset value is on
	if (cleanedSettings.redactCallerExecutions === true) {
		delete cleanedSettings.redactCallerExecutions;
	}

	return cleanedSettings;
}

export type ReplaceInvalidCredentialsCache = Map<string, INodeCredentialsDetails>;

function credentialCacheKey(parts: readonly string[]): string {
	return JSON.stringify(parts) ?? '';
}

/** Load the names of resolved package credentials without reading their data. */
export async function cacheCredentialNames(ids: string[], cache: ReplaceInvalidCredentialsCache) {
	if (ids.length < 2) return;
	for (const batch of chunkIds(ids)) {
		const credentials = await Container.get(CredentialsRepository).findNamesAndTypesByIds(batch);
		for (const { id, type, name } of credentials) {
			cache.set(credentialCacheKey(['id', type, id]), { id, name });
		}
	}
}

/** Resolve the credential names used in one group of package writes. */
export async function cacheImportCredentialNames(
	workflows: IWorkflowBase[],
	allowed?: ReadonlySet<string>,
) {
	const cache: ReplaceInvalidCredentialsCache = new Map();
	const ids = new Set<string>();
	for (const workflow of workflows) {
		for (const node of workflow.nodes ?? []) {
			if (node.disabled || !node.credentials) continue;
			for (const ref of Object.values(node.credentials)) {
				if (ref?.id && !ref.__aiGatewayManaged && (!allowed || allowed.has(ref.id)))
					ids.add(ref.id);
			}
		}
	}
	await cacheCredentialNames([...ids], cache);
	return cache;
}

/** Do not save an outdated credential reference after policy review. */
export async function assertImportCredentialNamesCurrent(
	workflows: IWorkflowBase[],
	cache: ReplaceInvalidCredentialsCache,
) {
	if (!cache.size) return;
	const expected = new Map<string, { type: string; name: string }>();
	for (const { nodes } of workflows) {
		for (const node of nodes) {
			if (node.disabled || !node.credentials) continue;
			for (const [type, ref] of Object.entries(node.credentials)) {
				if (!ref?.id || ref.__aiGatewayManaged || expected.has(ref.id)) continue;
				const resolved = cache.get(credentialCacheKey(['id', type, ref.id]));
				if (resolved) expected.set(ref.id, { type, name: resolved.name });
			}
		}
	}
	for (const ids of chunkIds([...expected.keys()])) {
		const current = await Container.get(CredentialsRepository).findNamesAndTypesByIds(ids);
		if (
			current.length !== ids.length ||
			current.some(({ id, type, name }) => {
				const original = expected.get(id);
				return original?.type !== type || original.name !== name;
			})
		) {
			throw new ConflictError('A credential changed during import. Try the import again.');
		}
	}
}

// Checking if credentials of old format are in use and run a DB check if they might exist uniquely
export async function replaceInvalidCredentials<T extends IWorkflowBase>(
	workflow: T,
	projectId: string,
	cache: ReplaceInvalidCredentialsCache = new Map(),
	/**
	 * Credential ids that a package import leaves unresolved. A reference to one of them stays as
	 * it is when no credential has the id: a credential with the same name is another credential.
	 */
	unresolvedIds: ReadonlySet<string> = new Set(),
): Promise<T> {
	const { nodes } = workflow;
	if (!nodes) return workflow;

	// for loop to run DB fetches sequential and use cache to keep pressure off DB
	// trade-off: longer response time for less DB queries

	for (const node of nodes) {
		if (!node.credentials || node.disabled) {
			continue;
		}
		// extract credentials types
		const allNodeCredentials = Object.entries(node.credentials);
		for (const [nodeCredentialType, nodeCredentials] of allNodeCredentials) {
			// Reject credential types that resolve to object internals,
			// so the dynamic lookups and writes below cannot reach the prototype chain.
			if (!isSafeObjectProperty(nodeCredentialType)) {
				continue;
			}
			// Skip undefined/null credentials (e.g. from SDK's newCredential() which serializes to undefined)
			if (nodeCredentials === null || nodeCredentials === undefined) {
				continue;
			}
			// AI Gateway managed credentials have no real DB record — skip, handled at execution time
			if (nodeCredentials.__aiGatewayManaged) continue;

			// Keep the Gateway credits backup choice when the reference is resolved again.
			// A cached reference can come from another node, so take the choice from this node only.
			const keepBackup = (resolved: INodeCredentialsDetails): INodeCredentialsDetails => {
				const { __aiGatewayFallback: _cachedBackup, ...reference } = resolved;
				return typeof nodeCredentials !== 'string' && nodeCredentials.__aiGatewayFallback === true
					? { ...reference, __aiGatewayFallback: true }
					: reference;
			};

			// Check if Node applies old credentials style
			if (typeof nodeCredentials === 'string' || nodeCredentials.id === null) {
				const name = typeof nodeCredentials === 'string' ? nodeCredentials : nodeCredentials.name;
				const cacheKey = credentialCacheKey(['name', nodeCredentialType, name]);
				const cachedCredential = cache.get(cacheKey);
				if (cachedCredential === undefined) {
					const credentials = await Container.get(CredentialsRepository).findByNameAndTypeInProject(
						name,
						nodeCredentialType,
						projectId,
					);
					// if credential name-type combination is unique, use it
					if (credentials?.length === 1) {
						const resolvedCredential = {
							id: credentials[0].id,
							name: credentials[0].name,
						};
						cache.set(cacheKey, resolvedCredential);
						node.credentials[nodeCredentialType] = keepBackup(resolvedCredential);
						continue;
					}

					// nothing found - add invalid credentials to cache to prevent further DB checks
					cache.set(cacheKey, {
						id: null,
						name,
					});
				} else {
					// get credentials from cache
					node.credentials[nodeCredentialType] = keepBackup(cachedCredential);
				}
				continue;
			}

			// Node has credentials with an ID

			const idCacheKey = credentialCacheKey(['id', nodeCredentialType, nodeCredentials.id]);
			const idAndNameCacheKey = credentialCacheKey([
				'idAndName',
				nodeCredentialType,
				nodeCredentials.id,
				nodeCredentials.name,
			]);
			const cachedFallback = cache.get(idAndNameCacheKey);
			if (cachedFallback !== undefined) {
				node.credentials[nodeCredentialType] = keepBackup(cachedFallback);
				continue;
			}

			// check if credentials for ID-type are not yet cached
			const cachedById = cache.get(idCacheKey);
			if (cachedById === undefined) {
				// check first if ID-type combination exists
				const credentials = await Container.get(CredentialsRepository).findOneBy({
					id: nodeCredentials.id,
					type: nodeCredentialType,
				});
				if (credentials) {
					const resolvedCredential = {
						id: credentials.id,
						name: credentials.name,
					};
					cache.set(idCacheKey, resolvedCredential);
					node.credentials[nodeCredentialType] = keepBackup(resolvedCredential);
					continue;
				}
				if (unresolvedIds.has(nodeCredentials.id)) {
					cache.set(idAndNameCacheKey, { ...nodeCredentials });
					continue;
				}
				// no credentials found for ID, check if some exist for name
				const credsByName = await Container.get(CredentialsRepository).findByNameAndTypeInProject(
					nodeCredentials.name,
					nodeCredentialType,
					projectId,
				);
				// if credential name-type combination is unique, take it
				if (credsByName?.length === 1) {
					// add found credential to cache
					const resolvedCredential = {
						id: credsByName[0].id,
						name: credsByName[0].name,
					};
					cache.set(idAndNameCacheKey, resolvedCredential);
					cache.set(
						credentialCacheKey(['id', nodeCredentialType, credsByName[0].id]),
						resolvedCredential,
					);
					node.credentials[nodeCredentialType] = keepBackup(resolvedCredential);
					continue;
				}

				// nothing found - add invalid credentials to cache to prevent further DB checks
				cache.set(idAndNameCacheKey, { ...nodeCredentials });
				continue;
			}

			// get credentials from cache
			node.credentials[nodeCredentialType] = keepBackup(cachedById);
		}
	}

	return workflow;
}

export async function getVariables(workflowId?: string, projectId?: string): Promise<IDataObject> {
	const [variables, project] = await Promise.all([
		Container.get(VariablesService).getAllCached(),
		// If projectId is not provided, try to get it from workflow
		workflowId && !projectId
			? Container.get(OwnershipService).getWorkflowProjectCached(workflowId)
			: null,
	]);

	// Either projectId passed or use project from workflow
	const projectIdToUse = projectId ?? project?.id;

	return Object.freeze(resolveVariables(variables, projectIdToUse));
}

/**
 * Determines if a parent execution should be restarted when a child execution completes.
 *
 * @param parentExecution - The parent execution metadata, if any
 * @returns true if the parent should be restarted, false otherwise
 */
export function shouldRestartParentExecution(
	parentExecution: RelatedExecution | undefined,
): parentExecution is RelatedExecution {
	if (parentExecution === undefined) {
		return false;
	}
	if (parentExecution.shouldResume === undefined) {
		return true; // Preserve existing behavior for executions started before the flag was introduced for backward compatibility.
	}
	return parentExecution.shouldResume;
}

/** The ids in either list, once each; `undefined` when both are empty. */
function unionIds(first: string[] | undefined, second: string[] | undefined) {
	const ids = new Set([...(first ?? []), ...(second ?? [])]);
	return ids.size > 0 ? [...ids].sort() : undefined;
}

/**
 * Updates a parent execution's nodeExecutionStack with the final results from a completed child execution.
 * This ensures that when the parent resumes, the Execute Workflow node (running in disabled mode)
 * returns the correct data from the child workflow's last node, rather than the original input.
 *
 * Note: In "run once for each item" mode, multiple child executions may complete concurrently and
 * attempt to update the same parent execution. This creates a race condition where the last child
 * to write wins. However, this is acceptable for Promise.race semantics - we only care that the
 * parent receives ONE child's final output (whichever child's update happens to be last before
 * the parent resumes), not which specific child. Only one child will successfully resume the parent
 * due to the atomic status check in ActiveExecutions.add().
 *
 * @param parentExecutionId - The execution ID of the waiting parent workflow
 * @param subworkflowResults - The final execution results from the child workflow
 * @returns whether the parent's stack was patched: `false` when the child carried no usable
 * result, or the parent was not in a state that can take one
 */
export async function updateParentExecutionWithChildResults(
	parentExecutionId: string,
	subworkflowResults: IRun,
	childExecution?: RelatedExecution,
	childWorkflowData?: IWorkflowBase,
): Promise<boolean> {
	const subworkflowError = subworkflowResults.data.resultData.error;
	const lastExecutedNodeData = getLastExecutedNodeData(subworkflowResults);
	const executionPersistence = Container.get(ExecutionPersistence);
	const hasResult = Boolean(subworkflowError || lastExecutedNodeData?.data);
	// Only a parent in re-execute mode takes a child without a result, and only its stack
	// tells. Read the cheap status first, so a parent that is not waiting skips the full load.
	if (!hasResult) {
		const rows = await executionPersistence.findStatusesByIds([parentExecutionId]);
		if (rows.find(({ id }) => id === parentExecutionId)?.status !== 'waiting') return false;
	}
	const parent = await executionPersistence.findSingleExecution(parentExecutionId, {
		includeData: true,
		unflattenData: true,
	});

	// A parent parked at a node boundary is not waiting on this child; its stack
	// head is the next node, whose input must not be replaced by the child's output.
	if (parent?.status !== 'waiting' || parent.data.waitReason === 'suspended') {
		return false;
	}

	const parentWithSubWorkflowResults = { data: { ...parent.data } };

	const nodeExecutionStack = parentWithSubWorkflowResults.data.executionData?.nodeExecutionStack;
	if (!nodeExecutionStack || nodeExecutionStack?.length === 0) {
		return false;
	}
	const reexecute = nodeExecutionStack[0].metadata?.resumeMode === 'reexecute';
	if (!reexecute && !hasResult) return false;

	// The parent may have moved on to a later wait since this child was spawned, and that wait
	// belongs to whichever children it parked on. A child left over from an earlier wait would
	// otherwise overwrite the node's input and resume the parent past the wait it is sitting in.
	// A parent parked by an older build carries no ids, so an untagged stack entry takes any child.
	const waitingChildExecutionIds = nodeExecutionStack[0].metadata?.waitingChildExecutionIds;
	if (
		childExecution &&
		waitingChildExecutionIds?.length &&
		!waitingChildExecutionIds.includes(childExecution.executionId)
	) {
		return false;
	}
	if (reexecute && waitingChildExecutionIds?.length) {
		const statuses = await executionPersistence.findStatusesByIds(waitingChildExecutionIds);
		if (
			statuses.length !== waitingChildExecutionIds.length ||
			statuses.some(({ status }) => !isTerminalExecutionStatus(status))
		)
			return false;
	}

	const reports: { data: IRun['data']; workflow?: IWorkflowBase }[] = [
		{ data: subworkflowResults.data, workflow: childWorkflowData },
	];
	if (reexecute) {
		for (const id of waitingChildExecutionIds ?? []) {
			if (id === childExecution?.executionId) continue;
			const sibling = await executionPersistence.findSingleExecution(id, {
				includeData: true,
				unflattenData: true,
			});
			if (!sibling) return false;
			reports.push({ data: sibling.data, workflow: sibling.workflowData });
		}
	}
	for (const report of reports) {
		// On resume the parent's flagged 'waiting' task is popped and the node re-runs disabled
		// (never calling `executeWorkflow` again), so the child's private-credential usage must
		// ride on the stack entry to reach the freshly stamped task (see `WorkflowExecute`).
		const childCredentialIds = report.workflow
			? Container.get(CredentialsPermissionChecker).getCredentialIdsForNodes(report.workflow.nodes)
			: [];
		const dynamicCredentialsUsage = summarizeDynamicCredentialsUsage(
			report.data,
			childCredentialIds,
		);
		if (Object.keys(dynamicCredentialsUsage).length > 0) {
			// Union with a sibling child's earlier report ("run once for each item" spawns several
			// children per wait) — flags only ever accumulate, like every other flag writer.
			const earlierUsage = nodeExecutionStack[0].metadata?.dynamicCredentialsUsage;
			const usedCredentialIds = unionIds(
				earlierUsage?.usedCredentialIds,
				dynamicCredentialsUsage.usedCredentialIds,
			);
			nodeExecutionStack[0].metadata = {
				...nodeExecutionStack[0].metadata,
				dynamicCredentialsUsage: {
					...earlierUsage,
					...dynamicCredentialsUsage,
					...(usedCredentialIds && { usedCredentialIds }),
				},
			};

			// Also stamp the parent's waiting task and runtime data right away: the parent may sit
			// in 'waiting' for a long time with the child's output already embedded in its data,
			// and redaction scans runData task flags. The resume pops this task; the stash above
			// restores the flags onto its replacement.
			const waitingTasks =
				parentWithSubWorkflowResults.data.resultData?.runData?.[nodeExecutionStack[0].node.name];
			const waitingTask = waitingTasks?.[waitingTasks.length - 1];
			if (waitingTask) {
				if (dynamicCredentialsUsage.usedDynamicCredentials) {
					waitingTask.usedDynamicCredentials = true;
				}
				if (dynamicCredentialsUsage.attemptedDynamicCredentials) {
					waitingTask.attemptedDynamicCredentials = true;
				}
				const waitingTaskCredentialIds = unionIds(
					waitingTask.usedCredentialIds,
					dynamicCredentialsUsage.usedCredentialIds,
				);
				if (waitingTaskCredentialIds) waitingTask.usedCredentialIds = waitingTaskCredentialIds;
			}
			const { runtimeData } = parentWithSubWorkflowResults.data.executionData ?? {};
			if (
				dynamicCredentialsUsage.usedDynamicCredentials &&
				dynamicCredentialsUsage.dynamicCredentialsResolvedUserId &&
				runtimeData
			) {
				runtimeData.executedByUserId = dynamicCredentialsUsage.dynamicCredentialsResolvedUserId;
			}
		}

		// The parent keeps a copy of the child's output (or error), so it redacts at least what the
		// child redacts. The resume restores this context as is, so escalate it before it is saved.
		// Without the child's saved workflow, the opt-out cannot be read, so the child's own
		// channels pass up.
		escalateSubWorkflowRedaction(
			parentWithSubWorkflowResults.data.executionData?.runtimeData,
			summarizeSubWorkflowRedaction(report.data, {
				includeOwn: report.workflow?.settings?.redactCallerExecutions !== false,
			}),
		);
	}

	if (!reexecute && subworkflowError) {
		// Record the error on the waiting parent's Execute Workflow node so the node
		// fails with error on resume instead of appearing as successful. `subExecution`
		// links the parent's node run to the failed child execution in the UI.
		nodeExecutionStack[0].metadata = {
			...nodeExecutionStack[0].metadata,
			resumeError: subworkflowError,
			...(childExecution && { subExecution: childExecution }),
		};
	} else if (!reexecute && lastExecutedNodeData?.data) {
		// Copy the sub workflow result to the parent execution's Execute Workflow node inputs
		// so that the Execute Workflow node returns the correct data when parent execution is resumed
		// and the Execute Workflow node is executed again in disabled mode.
		const policy = subworkflowResults.data.subWorkflowOutput;
		if (policy) {
			if (!childWorkflowData) {
				throw new UnexpectedError('The saved child workflow is required to collect its output.');
			}
			const workflow = new Workflow({
				...childWorkflowData,
				nodeTypes: Container.get(NodeTypes),
			});
			nodeExecutionStack[0].data = {
				main: await collectSubWorkflowOutput(subworkflowResults, workflow, policy),
			};
		} else {
			// Executions saved without a policy keep the legacy resume behavior.
			nodeExecutionStack[0].data = lastExecutedNodeData.data;
		}
	}

	await executionPersistence.updateExistingExecution(
		parentExecutionId,
		parentWithSubWorkflowResults,
	);

	return true;
}

/**
 * Removes the last run data entry so the node is not displayed as executed twice
 * when resuming. If the entry had an inputOverride (e.g. for chat tool or HITL
 * nodes), a placeholder entry is pushed back preserving only the inputOverride
 * and source so the LLM's input stays visible in logs after the execution resumes.
 */
export function preserveInputOverride(runDataArray: ITaskData[]): void {
	const entryToPop = runDataArray.pop()!;
	const preservedInputOverride = entryToPop.inputOverride;
	if (preservedInputOverride) {
		runDataArray.push({
			startTime: 0,
			executionTime: 0,
			executionIndex: 0,
			source: entryToPop.source,
			inputOverride: preservedInputOverride,
		});
	}
}
