import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
	type IPollFunctions,
} from 'n8n-workflow';

import { outputPath, readFolder, searchCondition, searchFiles } from './GenericFunctions';

export const WINDOW_LIMIT = 1000;

// Each poll reads these seconds again: a write that is still committing during a poll can carry a time before it
export const LATE_WRITE_SECONDS = 10;

const VERSION_FLOOR =
	'This trigger needs Nextcloud 34 or later. On Nextcloud 33 it needs 33.0.1 or later, and on Nextcloud 32 it needs 32.0.7 or later.';

const FILES_ONLY = '<d:not><d:is-collection/></d:not>';

function changedBetween(since: number, until: number) {
	const arms = ['nc:upload_time', 'd:getlastmodified'].map(
		(prop) =>
			`<d:and>${searchCondition('gte', prop, since)}${searchCondition('lte', prop, until)}</d:and>`,
	);
	return `<d:and>${FILES_ONLY}<d:or>${arms.join('')}</d:or></d:and>`;
}

function changedAt(item: IDataObject) {
	return Math.max(
		...[item.lastModified, item.uploadTime].map(
			(value) => Math.floor(Date.parse(String(value)) / 1000) || 0,
		),
	);
}

const changeKey = (item: IDataObject) => `${String(item.fileId)}:${String(item.eTag)}`;

/** Replaces the whole state, so no key of an earlier watch stays behind */
function startWatch(state: IDataObject, watch: string, cursor: IDataObject) {
	Object.keys(state).forEach((key) => delete state[key]);
	Object.assign(state, { watch, ...cursor });
}

export class NextCloudTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Nextcloud Trigger',
		name: 'nextCloudTrigger',
		icon: 'file:nextcloud.svg',
		group: ['trigger'],
		version: 1,
		description: 'Starts the workflow when a file is created or updated in a Nextcloud folder',
		subtitle: '={{$parameter["path"]}}',
		defaults: {
			name: 'Nextcloud Trigger',
		},
		credentials: [
			{
				name: 'nextCloudApi',
				required: true,
				displayOptions: {
					show: {
						authentication: ['accessToken'],
					},
				},
			},
			{
				name: 'nextCloudOAuth2Api',
				required: true,
				displayOptions: {
					show: {
						authentication: ['oAuth2'],
					},
				},
			},
		],
		polling: true,
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		properties: [
			{
				displayName: VERSION_FLOOR,
				name: 'versionNotice',
				type: 'notice',
				default: '',
			},
			{
				displayName: 'Authentication',
				name: 'authentication',
				type: 'options',
				options: [
					{
						name: 'Access Token',
						value: 'accessToken',
					},
					{
						name: 'OAuth2',
						value: 'oAuth2',
					},
				],
				default: 'accessToken',
			},
			{
				displayName: 'Watch For',
				name: 'event',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'File Created or Updated',
						value: 'fileCreatedOrUpdated',
						description:
							'A file was uploaded, overwritten or edited. Nextcloud does not tell a new file from a changed one.',
					},
				],
				default: 'fileCreatedOrUpdated',
			},
			{
				displayName: 'Folder',
				name: 'path',
				type: 'string',
				default: '/',
				placeholder: 'e.g. /invoices',
				description:
					'The folder to watch. Changes in its subfolders also start the workflow. A file moved or copied in from another folder does not, because Nextcloud keeps its old times. Files that this workflow writes into the folder or its subfolders start it again, so write its output to another folder.',
			},
		],
	};

	async poll(this: IPollFunctions): Promise<INodeExecutionData[][] | null> {
		const folder = outputPath(
			this.getNodeParameter('path', '/', { ensureType: 'string' }) as string,
		);

		const { isFolder, serverTime } = await readFolder.call(this, folder).catch((error) => {
			if (error instanceof NodeApiError && error.httpCode === '404') {
				throw new NodeOperationError(this.getNode(), `The folder "${folder}" does not exist`, {
					description: 'Check the "Folder" field. The folder may have been renamed or deleted.',
					failure: { cause: 'configuration-invalid' },
				});
			}
			throw error;
		});
		if (!isFolder) {
			throw new NodeOperationError(this.getNode(), `"${folder}" is a file, not a folder`, {
				description: 'Set "Folder" to the folder that holds the file.',
				failure: { cause: 'configuration-invalid' },
			});
		}
		if (!Number.isFinite(serverTime)) {
			throw new NodeOperationError(this.getNode(), 'Nextcloud sent no valid Date header', {
				description:
					'The trigger reads the time from the server. Check that no proxy removes the Date header.',
			});
		}

		const search = async (where: string, limit: number) =>
			await searchFiles.call(this, folder, where, limit).catch((error) => {
				if (error instanceof NodeApiError && error.httpCode === '400') {
					throw new NodeOperationError(this.getNode(), error, {
						// Publish shows only the message, so it names the likely cause
						message:
							'Nextcloud rejected the search. This Nextcloud version may be too old for this trigger',
						description: `Older Nextcloud versions cannot search by upload time. ${VERSION_FLOOR} Update Nextcloud to use this trigger.`,
						failure: { cause: 'configuration-invalid' },
					});
				}
				throw error;
			});

		if (this.getMode() === 'manual') {
			const [newest] = await search(FILES_ONLY, 1);
			if (!newest) {
				throw new NodeOperationError(this.getNode(), `No files found in "${folder}"`, {
					description: 'Add a file to the folder or its subfolders, then test again.',
				});
			}
			return [this.helpers.returnJsonArray([newest])];
		}

		this.declareBoundedPoll?.();
		const state = this.getWorkflowStaticData('node');
		const watch = `folder:${folder}`;
		if (state.watch !== watch || typeof state.since !== 'number') {
			// n8n runs this first poll on publish, so a Nextcloud that cannot search by upload time fails the publish
			await search(changedBetween(serverTime, serverTime), 1);
			startWatch(state, watch, { since: serverTime, seen: [] });
			return null;
		}

		const since = state.since;
		const seen = new Map(
			(Array.isArray(state.seen) ? state.seen : []).filter(
				(entry): entry is [string, number] =>
					Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number',
			),
		);
		// The deadline is checked only before a search, so half the budget is left for a slow last search
		const deadline = Date.now() + this.getPollBudgetMs() / 2;
		const changes: IDataObject[] = [];
		let drained = since - 1;
		let until = Math.min(
			serverTime,
			drained + (typeof state.width === 'number' ? state.width : Infinity),
		);
		while (drained < serverTime && Date.now() < deadline) {
			const from = drained + 1;
			// One result more than the limit tells a full window from one with too many files
			const items = await search(changedBetween(from, until), WINDOW_LIMIT + 1);
			if (items.length > WINDOW_LIMIT && until > from) {
				until = from + Math.floor((until - from) / 2);
				continue;
			}
			if (items.length > WINDOW_LIMIT) {
				this.logger.warn(
					`Nextcloud Trigger: more than ${WINDOW_LIMIT} files changed in "${folder}" at ${new Date(from * 1000).toISOString()}. The trigger skips the rest of that second.`,
				);
			}
			changes.push(...items);
			drained = until;
			until = Math.min(serverTime, until + 2 * (until - from + 1));
		}

		const fresh = [...new Map(changes.map((item) => [changeKey(item), item])).values()]
			.filter((item) => !seen.has(changeKey(item)))
			.sort((a, b) => changedAt(a) - changedAt(b));

		const nextSince = Math.max(since, Math.min(drained + 1, serverTime - LATE_WRITE_SECONDS));
		changes.forEach((item) => seen.set(changeKey(item), changedAt(item)));
		state.since = nextSince;
		state.seen = [...seen].filter(([, time]) => time >= nextSince);
		// A poll that runs out of time keeps its narrowed window, so a large backlog still drains over several polls
		state.width = until < serverTime ? until - drained : undefined;

		return fresh.length > 0 ? [this.helpers.returnJsonArray(fresh)] : null;
	}
}
