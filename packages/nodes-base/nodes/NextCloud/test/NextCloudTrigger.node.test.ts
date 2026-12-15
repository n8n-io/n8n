import { testPollingTriggerNode } from '@test/nodes/TriggerHelpers';
import { PollContext } from 'n8n-core';
import type { IDataObject, INode, INodeType, INodeTypes } from 'n8n-workflow';
import { NodeApiError, NodeOperationError, Workflow, getNodeParameters } from 'n8n-workflow';
import nock from 'nock';

import { findFile, readFolder, searchFiles } from '../GenericFunctions';
import { LATE_WRITE_SECONDS, NextCloudTrigger, WINDOW_LIMIT } from '../NextCloudTrigger.node';

vi.mock('../GenericFunctions', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../GenericFunctions')>();
	return {
		...actual,
		findFile: vi.fn(actual.findFile),
		readFolder: vi.fn(actual.readFolder),
		searchFiles: vi.fn(actual.searchFiles),
	};
});

const apiError = (httpCode: string) =>
	new NodeApiError({ name: 'Nextcloud Trigger' } as INode, { message: httpCode }, { httpCode });

const root = 'https://nextcloud.example.com';
const credential = { webDavUrl: `${root}/remote.php/webdav`, user: 'alice', password: 'secret' };
const serverDate = 'Mon, 07 Dec 2026 10:00:00 GMT';
const now = Date.parse(serverDate) / 1000;

const multistatus = (responses: string[]) => `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns">${responses.join('')}
</d:multistatus>`;

const response = (href: string, props: string) => `
  <d:response>
    <d:href>${href}</d:href>
    <d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>`;

function file(name: string, fileId: number, eTag: string, modified: number, uploaded = 0) {
	return response(
		`/remote.php/dav/files/alice/Finance/${name}`,
		`<oc:fileid>${fileId}</oc:fileid><d:getetag>"${eTag}"</d:getetag><d:getlastmodified>${new Date(modified * 1000).toUTCString()}</d:getlastmodified><d:getcontenttype>text/plain</d:getcontenttype><d:resourcetype/><nc:upload_time>${uploaded}</nc:upload_time>`,
	);
}

const manyFiles = (count: number, modified: number) =>
	Array.from({ length: count }, (_, index) =>
		file(`f${index}.txt`, 1000 + index, `m${index}`, modified),
	);

function fakeFolder({
	resourceType = '<d:resourcetype><d:collection/></d:resourcetype>',
	headers = { Date: serverDate },
	path = /^\/remote\.php\/webdav\/+Finance$/,
}: { resourceType?: string; headers?: Record<string, string>; path?: RegExp } = {}) {
	return nock(root)
		.intercept(path, 'PROPFIND')
		.reply(207, multistatus([response('/remote.php/webdav/Finance/', resourceType)]), headers);
}

function fakeSearch(results: string[][], elapsedMs: number[] = []) {
	const bodies: string[] = [];
	nock(root)
		.get('/ocs/v2.php/cloud/user')
		.query({ format: 'json' })
		.reply(200, { ocs: { data: { id: 'alice' } } });
	results.forEach((items, index) =>
		nock(root)
			.intercept('/remote.php/dav/', 'SEARCH', (body: string) => {
				bodies.push(body);
				return true;
			})
			.reply(() => {
				vi.setSystemTime(Date.now() + (elapsedMs[index] ?? 0));
				return [207, multistatus(items)];
			}),
	);
	return bodies;
}

const literal = (operator: string, prop: string, value: number) =>
	`<d:${operator}><d:prop><${prop}/></d:prop><d:literal>${value}</d:literal></d:${operator}>`;

const windowOf = (since: number, until: number) =>
	['nc:upload_time', 'd:getlastmodified']
		.map((prop) => `<d:and>${literal('gte', prop, since)}${literal('lte', prop, until)}</d:and>`)
		.join('');

function fakeFile(item: string) {
	return nock(root)
		.intercept(/^\/remote\.php\/webdav\/+Finance\/a\.txt$/, 'PROPFIND')
		.reply(207, multistatus([item]));
}

async function poll(
	workflowStaticData: IDataObject,
	options: {
		mode?: 'manual' | 'trigger';
		pollBudgetMs?: number;
		path?: string;
		file?: { mode: 'path' | 'id'; value: string };
	} = {},
) {
	const declareBoundedPoll = vi.fn();
	const { response: result } = await testPollingTriggerNode(NextCloudTrigger, {
		credential,
		mode: options.mode,
		pollBudgetMs: options.pollBudgetMs,
		declareBoundedPoll,
		workflowStaticData,
		node: {
			parameters: {
				authentication: 'accessToken',
				...(options.file
					? { watch: 'file', file: { __rl: true, ...options.file } }
					: { path: options.path ?? '/Finance/' }),
			},
		},
	});
	return { result, declareBoundedPoll };
}

const emittedPaths = (result: unknown) =>
	(result as Array<Array<{ json: IDataObject }>>)[0].map(({ json }) => json.path);

describe('Nextcloud Trigger', () => {
	beforeAll(() => {
		nock.disableNetConnect();
	});

	afterAll(() => {
		nock.enableNetConnect();
	});

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		nock.cleanAll();
	});

	describe('description', () => {
		const { description } = new NextCloudTrigger();

		it('is a polling trigger with no input', () => {
			expect(description.name).toBe('nextCloudTrigger');
			expect(description.displayName).toBe('Nextcloud Trigger');
			expect(description.group).toEqual(['trigger']);
			expect(description.polling).toBe(true);
			expect(description.inputs).toEqual([]);
			expect(description.outputs).toEqual(['main']);
		});

		it('uses the credentials of the Nextcloud node', () => {
			expect(description.credentials?.map(({ name }) => name)).toEqual([
				'nextCloudApi',
				'nextCloudOAuth2Api',
			]);
		});

		it.each([
			{ parameters: { watch: 'folder', path: '/Finance' }, subtitle: '/Finance' },
			{
				parameters: { watch: 'file', file: { __rl: true, mode: 'path', value: '/Finance/a.txt' } },
				subtitle: '/Finance/a.txt',
			},
			{
				parameters: { watch: 'file', file: { __rl: true, mode: 'id', value: '301' } },
				subtitle: '301',
			},
		])('shows "$subtitle" as the subtitle', ({ parameters, subtitle }) => {
			const nodeTypes: INodeTypes = {
				getByName: () => new NextCloudTrigger() as INodeType,
				getByNameAndVersion: () => new NextCloudTrigger() as INodeType,
				getKnownTypes: () => ({}),
			};
			const workflow = new Workflow({
				nodes: [
					{
						id: '1',
						name: 'Nextcloud Trigger',
						type: 'n8n-nodes-base.nextCloudTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters,
					},
				],
				connections: {},
				active: false,
				nodeTypes,
			});

			expect(
				workflow.expression.getSimpleParameterValue(
					workflow.getNode('Nextcloud Trigger')!,
					description.subtitle,
					'internal',
					{},
				),
			).toBe(subtitle);
		});

		it('shows the folder fields only for a folder and the file fields only for a file', () => {
			const shown = (watch: string) =>
				getNodeParameters(description.properties, { watch }, true, false, null, description);

			expect(shown('folder')).toEqual({
				versionNotice: '',
				authentication: 'accessToken',
				watch: 'folder',
				event: 'fileCreatedOrUpdated',
				path: '/',
			});
			expect(shown('file')).toEqual({
				authentication: 'accessToken',
				watch: 'file',
				event: 'fileUpdated',
				file: { __rl: true, mode: 'path', value: '' },
			});
		});
	});

	describe('first poll', () => {
		it('records the server time and emits nothing', async () => {
			fakeFolder();
			fakeSearch([[file('a.txt', 301, 'e1', now)]]);
			const state: IDataObject = {};

			const { result, declareBoundedPoll } = await poll(state);

			expect(result).toBeNull();
			expect(state).toEqual({ watch: 'folder:/Finance', since: now, seen: [] });
			expect(declareBoundedPoll).toHaveBeenCalled();
			expect(nock.isDone()).toBe(true);
		});

		it('searches by upload time once, so an old Nextcloud fails at publish', async () => {
			fakeFolder();
			const bodies = fakeSearch([[]]);

			await poll({});

			expect(bodies).toHaveLength(1);
			expect(bodies[0]).toContain(windowOf(now, now));
			expect(bodies[0]).toContain('<d:nresults>1</d:nresults>');
		});

		it('saves nothing when Nextcloud rejects the first search', async () => {
			fakeFolder();
			vi.mocked(searchFiles).mockRejectedValueOnce(apiError('400'));
			const state: IDataObject = {};

			await expect(poll(state)).rejects.toThrow('This Nextcloud version may be too old');
			expect(state).toEqual({});
		});

		it('watches the root folder', async () => {
			fakeFolder({ path: /^\/remote\.php\/webdav\/*$/ });
			const bodies = fakeSearch([[]]);
			const state: IDataObject = {};

			await poll(state, { path: '/' });

			expect(state).toEqual({ watch: 'folder:/', since: now, seen: [] });
			expect(bodies[0]).toContain('<d:href>/files/alice</d:href>');
		});

		it('starts again when the watched folder changes, without the narrowed window of the old folder', async () => {
			fakeFolder();
			fakeSearch([[]]);
			const state: IDataObject = {
				watch: 'folder:/Archive',
				since: now - 600,
				seen: [['1:a', now]],
				width: 51,
			};

			const { result } = await poll(state);

			expect(result).toBeNull();
			expect(state).toEqual({ watch: 'folder:/Finance', since: now, seen: [] });
		});
	});

	describe('later polls', () => {
		it('searches the window from the cursor to the server time and emits the oldest change first', async () => {
			fakeFolder();
			const bodies = fakeSearch([
				[file('late.txt', 302, 'e2', now - 5), file('early.txt', 301, 'e1', now - 900, now - 30)],
			]);
			const state: IDataObject = { watch: 'folder:/Finance', since: now - 60, seen: [] };

			const { result } = await poll(state);

			expect(emittedPaths(result)).toEqual(['/Finance/early.txt', '/Finance/late.txt']);
			expect(bodies).toHaveLength(1);
			expect(bodies[0]).toContain('<d:href>/files/alice/Finance</d:href>');
			expect(bodies[0]).toContain(
				`<d:where><d:and><d:not><d:is-collection/></d:not><d:or>${windowOf(now - 60, now)}</d:or></d:and></d:where>`,
			);
			expect(bodies[0]).toContain(`<d:nresults>${WINDOW_LIMIT + 1}</d:nresults>`);
			expect(state).toEqual({
				watch: 'folder:/Finance',
				since: now - LATE_WRITE_SECONDS,
				seen: [['302:e2', now - 5]],
			});
		});

		it('does not emit a change it already emitted, but emits a new version of the same file', async () => {
			fakeFolder();
			fakeSearch([[file('a.txt', 301, 'e1', now - 8), file('b.txt', 302, 'e3', now - 4)]]);
			const state: IDataObject = {
				watch: 'folder:/Finance',
				since: now - 20,
				seen: [
					['301:e1', now - 8],
					['302:e2', now - 15],
				],
			};

			const { result } = await poll(state);

			expect(emittedPaths(result)).toEqual(['/Finance/b.txt']);
			expect(state.seen).toEqual([
				['301:e1', now - 8],
				['302:e3', now - 4],
			]);
		});

		it('remembers an upload with an old modified time by its upload time, so the next poll does not emit it again', async () => {
			fakeFolder();
			fakeSearch([[file('desk.txt', 301, 'e1', now - 900, now - 3)]]);
			const state: IDataObject = { watch: 'folder:/Finance', since: now - 60, seen: [] };

			const first = await poll(state);
			expect(emittedPaths(first.result)).toEqual(['/Finance/desk.txt']);
			expect(state.seen).toEqual([['301:e1', now - 3]]);

			fakeFolder();
			fakeSearch([[file('desk.txt', 301, 'e1', now - 900, now - 3)]]);
			const second = await poll(state);
			expect(second.result).toBeNull();
		});

		it('drops remembered changes that are older than the next window', async () => {
			fakeFolder();
			fakeSearch([[]]);
			const state: IDataObject = {
				watch: 'folder:/Finance',
				since: now - 300,
				seen: [
					['301:e1', now - 290],
					['302:e2', now - 3],
				],
			};

			const { result } = await poll(state);

			expect(result).toBeNull();
			expect(state).toEqual({
				watch: 'folder:/Finance',
				since: now - LATE_WRITE_SECONDS,
				seen: [['302:e2', now - 3]],
			});
		});

		it('halves a window that returns too many files, then searches the rest', async () => {
			const since = now - 100;
			fakeFolder();
			const bodies = fakeSearch([
				manyFiles(WINDOW_LIMIT + 1, now - 20),
				[file('old.txt', 301, 'e1', now - 70)],
				[file('new.txt', 302, 'e2', now - 20)],
			]);
			const state: IDataObject = { watch: 'folder:/Finance', since, seen: [] };

			const { result } = await poll(state);

			expect(bodies.map((body) => body.includes(windowOf(since, now)))).toEqual([
				true,
				false,
				false,
			]);
			expect(bodies[1]).toContain(windowOf(since, since + 50));
			expect(bodies[2]).toContain(windowOf(since + 51, now));
			expect(emittedPaths(result)).toEqual(['/Finance/old.txt', '/Finance/new.txt']);
			expect(state.since).toBe(now - LATE_WRITE_SECONDS);
		});

		it('grows the next window from the last one that worked', async () => {
			const since = now - 1000;
			fakeFolder();
			const bodies = fakeSearch([
				manyFiles(WINDOW_LIMIT + 1, now - 20),
				manyFiles(WINDOW_LIMIT + 1, since + 400),
				[file('a.txt', 301, 'e1', since + 100)],
				[file('b.txt', 302, 'e2', since + 600)],
				[file('c.txt', 303, 'e3', now - 20)],
			]);
			const state: IDataObject = { watch: 'folder:/Finance', since, seen: [] };

			const { result } = await poll(state);

			expect(bodies).toHaveLength(5);
			expect(bodies[2]).toContain(windowOf(since, since + 250));
			expect(bodies[3]).toContain(windowOf(since + 251, since + 752));
			expect(bodies[4]).toContain(windowOf(since + 753, now));
			expect(emittedPaths(result)).toEqual(['/Finance/a.txt', '/Finance/b.txt', '/Finance/c.txt']);
		});

		it('emits a full one-second window instead of narrowing it further, with a warning', async () => {
			const warn = vi.fn();
			vi.spyOn(PollContext.prototype, 'logger', 'get').mockReturnValue({
				warn,
			} as unknown as PollContext['logger']);
			fakeFolder();
			const bodies = fakeSearch([manyFiles(WINDOW_LIMIT + 1, now)]);
			const state: IDataObject = { watch: 'folder:/Finance', since: now, seen: [] };

			const { result } = await poll(state);

			expect(warn).toHaveBeenCalledWith(
				expect.stringContaining(`more than ${WINDOW_LIMIT} files changed in "/Finance"`),
			);
			expect(bodies).toHaveLength(1);
			expect(bodies[0]).toContain(windowOf(now, now));
			expect(emittedPaths(result)).toHaveLength(WINDOW_LIMIT + 1);
			expect(state.since).toBe(now);
			expect(state.seen).toHaveLength(WINDOW_LIMIT + 1);
		});
	});

	describe('poll budget', () => {
		it('sends no search when the budget is used up, and keeps the cursor', async () => {
			fakeFolder();
			const state: IDataObject = {
				watch: 'folder:/Finance',
				since: now - 60,
				seen: [['301:e1', now - 5]],
			};

			const { result } = await poll(state, { pollBudgetMs: 0 });

			expect(result).toBeNull();
			expect(state).toEqual({
				watch: 'folder:/Finance',
				since: now - 60,
				seen: [['301:e1', now - 5]],
			});
		});

		it('saves only the part of the window it finished', async () => {
			const since = now - 100;
			fakeFolder();
			const bodies = fakeSearch(
				[manyFiles(WINDOW_LIMIT + 1, now - 20), [file('old.txt', 301, 'e1', now - 70)]],
				[0, 1200],
			);
			const state: IDataObject = { watch: 'folder:/Finance', since, seen: [['302:e2', now - 3]] };

			const { result } = await poll(state, { pollBudgetMs: 2000 });

			expect(bodies).toHaveLength(2);
			expect(emittedPaths(result)).toEqual(['/Finance/old.txt']);
			expect(state).toEqual({
				watch: 'folder:/Finance',
				since: since + 51,
				seen: [['302:e2', now - 3]],
			});
		});

		it('goes on narrowing the window in the next poll when the budget runs out first', async () => {
			const since = now - 100;
			const state: IDataObject = { watch: 'folder:/Finance', since, seen: [] };
			fakeFolder();
			fakeSearch([manyFiles(WINDOW_LIMIT + 1, now - 20)], [1200]);

			const first = await poll(state, { pollBudgetMs: 2000 });

			expect(first.result).toBeNull();
			expect(state).toEqual({ watch: 'folder:/Finance', since, seen: [], width: 51 });

			fakeFolder();
			const bodies = fakeSearch([[file('old.txt', 301, 'e1', now - 70)], []]);

			const second = await poll(state);

			expect(bodies[0]).toContain(windowOf(since, since + 50));
			expect(bodies[1]).toContain(windowOf(since + 51, now));
			expect(emittedPaths(second.result)).toEqual(['/Finance/old.txt']);
			expect(state).toEqual({
				watch: 'folder:/Finance',
				since: now - LATE_WRITE_SECONDS,
				seen: [],
			});
		});
	});

	describe('manual run', () => {
		it('returns the newest file and leaves the cursor alone', async () => {
			fakeFolder();
			const bodies = fakeSearch([[file('newest.txt', 305, 'e5', now - 2)]]);
			const state: IDataObject = { watch: 'folder:/Finance', since: now - 60, seen: [] };

			const { result, declareBoundedPoll } = await poll(state, { mode: 'manual' });

			expect(emittedPaths(result)).toEqual(['/Finance/newest.txt']);
			expect(bodies[0]).toContain('<d:where><d:not><d:is-collection/></d:not></d:where>');
			expect(bodies[0]).toContain('<d:nresults>1</d:nresults>');
			expect(state).toEqual({ watch: 'folder:/Finance', since: now - 60, seen: [] });
			expect(declareBoundedPoll).not.toHaveBeenCalled();
		});

		it('fails with a clear message when the folder holds no files', async () => {
			fakeFolder();
			fakeSearch([[]]);

			await expect(poll({}, { mode: 'manual' })).rejects.toThrow('No files found in "/Finance"');
		});
	});

	describe('watch a file', () => {
		const byPath = { mode: 'path', value: '/Finance/a.txt' } as const;
		const byId = { mode: 'id', value: '301' } as const;
		const watched = () => ({ watch: 'file:path:/Finance/a.txt', key: '301:e1' });

		it('reads the file once on the first poll, emits nothing and stores its key', async () => {
			fakeFile(file('a.txt', 301, 'e1', now - 60));
			const state: IDataObject = {};

			const { result, declareBoundedPoll } = await poll(state, { file: byPath });

			expect(result).toBeNull();
			expect(state).toEqual({ watch: 'file:path:/Finance/a.txt', key: '301:e1' });
			expect(declareBoundedPoll).toHaveBeenCalled();
			expect(nock.isDone()).toBe(true);
		});

		it('finds the file by ID with a SEARCH on oc:fileid in the user root', async () => {
			const bodies = fakeSearch([[file('a.txt', 301, 'e1', now - 60)]]);
			const state: IDataObject = {};

			await poll(state, { file: byId });

			expect(bodies).toHaveLength(1);
			expect(bodies[0]).toContain('<d:href>/files/alice</d:href>');
			expect(bodies[0]).toContain(
				'<d:where><d:eq><d:prop><oc:fileid/></d:prop><d:literal>301</d:literal></d:eq></d:where>',
			);
			expect(state).toEqual({ watch: 'file:id:301', key: '301:e1' });
		});

		it('emits nothing on a later poll when the file and its ETag are the same', async () => {
			fakeFile(file('a.txt', 301, 'e1', now - 60));
			const state: IDataObject = watched();

			const { result } = await poll(state, { file: byPath });

			expect(result).toBeNull();
			expect(state).toEqual({ watch: 'file:path:/Finance/a.txt', key: '301:e1' });
		});

		it('emits the file once when its ETag changes, with the fields of a folder watch', async () => {
			fakeFile(file('a.txt', 301, 'e2', now - 5, now - 30));
			const state: IDataObject = watched();

			const { result } = await poll(state, { file: byPath });

			expect(result).toEqual([
				[
					{
						json: {
							path: '/Finance/a.txt',
							fileId: '301',
							lastModified: 'Mon, 07 Dec 2026 09:59:55 GMT',
							contentType: 'text/plain',
							uploadTime: 'Mon, 07 Dec 2026 09:59:30 GMT',
							type: 'file',
							eTag: 'e2',
						},
					},
				],
			]);
			expect(state).toEqual({ watch: 'file:path:/Finance/a.txt', key: '301:e2' });
		});

		it.each([
			{ file: { mode: 'path', value: 'Finance/a.txt' }, state: watched() },
			{ file: { mode: 'id', value: ' 301 ' }, state: { watch: 'file:id:301', key: '301:e1' } },
		] as const)(
			'keeps the watch when the File value is written differently: $file.value',
			async ({ file: locator, state: stored }) => {
				if (locator.mode === 'path') fakeFile(file('a.txt', 301, 'e2', now - 5));
				else fakeSearch([[file('a.txt', 301, 'e2', now - 5)]]);
				const state: IDataObject = { ...stored };

				const { result } = await poll(state, { file: locator });

				expect(emittedPaths(result)).toEqual(['/Finance/a.txt']);
				expect(state).toEqual({ ...stored, key: '301:e2' });
			},
		);

		it('fails with a clear error when Nextcloud returns no item for the path', async () => {
			fakeFile('');

			await expect(poll(watched(), { file: byPath })).rejects.toThrow(
				'Nextcloud returned no item for "/Finance/a.txt"',
			);
		});

		it('emits a new file that takes the watched path, even with the same ETag', async () => {
			fakeFile(file('a.txt', 302, 'e1', now - 5));
			const state: IDataObject = watched();

			const { result } = await poll(state, { file: byPath });

			expect(emittedPaths(result)).toEqual(['/Finance/a.txt']);
			expect(state).toEqual({ watch: 'file:path:/Finance/a.txt', key: '302:e1' });
		});

		it.each(
			[
				{
					by: 'ID',
					file: byId,
					fake: () => fakeSearch([[]]),
					message: 'No file has the ID 301',
					description:
						'Check the "File" field. The file may be deleted, or the credential cannot see it.',
				},
				{
					by: 'path',
					file: byPath,
					fake: () => vi.mocked(findFile).mockResolvedValueOnce(undefined),
					message: 'The file "/Finance/a.txt" does not exist',
					description:
						'Check the "File" field. The file may be renamed, moved or deleted, or the credential cannot see it.',
				},
			].flatMap((missing) =>
				(['trigger', 'manual'] as const).map((mode) => ({ ...missing, mode })),
			),
		)(
			'fails with a configuration problem when the file does not exist (by $by, $mode)',
			async ({ file, fake, message, description, mode }) => {
				fake();
				const state: IDataObject = {};

				await expect(poll(state, { file, mode })).rejects.toMatchObject({
					message,
					description,
					failure: { cause: 'configuration-invalid' },
				});
				expect(state).toEqual({});
			},
		);

		it('keeps the key and emits nothing while the file is missing after the first poll', async () => {
			fakeSearch([[]]);
			const state: IDataObject = { watch: 'file:id:301', key: '301:e1' };

			const { result } = await poll(state, { file: byId });

			expect(result).toBeNull();
			expect(state).toEqual({ watch: 'file:id:301', key: '301:e1' });
		});

		it('rejects a folder as a configuration problem', async () => {
			fakeFile(
				response(
					'/remote.php/webdav/Finance/a.txt/',
					'<oc:fileid>301</oc:fileid><d:resourcetype><d:collection/></d:resourcetype>',
				),
			);

			await expect(poll({}, { file: byPath })).rejects.toMatchObject({
				message: '"/Finance/a.txt" is a folder, not a file',
				failure: { cause: 'configuration-invalid' },
			});
		});

		it('rejects a file ID that is not a number as a configuration problem, without a request', async () => {
			await expect(poll({}, { file: { mode: 'id', value: 'abc' } })).rejects.toMatchObject({
				message: '"abc" is not a valid file ID',
				failure: { cause: 'configuration-invalid' },
			});
		});

		it('returns the file as it is now on a manual run and leaves the state alone', async () => {
			fakeFile(file('a.txt', 301, 'e2', now - 5));
			const state: IDataObject = watched();

			const { result, declareBoundedPoll } = await poll(state, { file: byPath, mode: 'manual' });

			expect(emittedPaths(result)).toEqual(['/Finance/a.txt']);
			expect(state).toEqual({ watch: 'file:path:/Finance/a.txt', key: '301:e1' });
			expect(declareBoundedPoll).not.toHaveBeenCalled();
		});

		it('starts again from now each time the watch switches between folder and file', async () => {
			const state: IDataObject = {
				watch: 'folder:/Finance',
				since: now - 600,
				seen: [['301:e1', now - 590]],
				width: 51,
			};

			fakeFile(file('a.txt', 301, 'e1', now - 5));
			expect((await poll(state, { file: byPath })).result).toBeNull();
			expect(state).toEqual({ watch: 'file:path:/Finance/a.txt', key: '301:e1' });

			fakeFolder();
			fakeSearch([[]]);
			expect((await poll(state)).result).toBeNull();
			expect(state).toEqual({ watch: 'folder:/Finance', since: now, seen: [] });

			fakeFile(file('a.txt', 301, 'e2', now - 5));
			expect((await poll(state, { file: byPath })).result).toBeNull();
			expect(state).toEqual({ watch: 'file:path:/Finance/a.txt', key: '301:e2' });
		});

		it('starts again from now when the watched file changes', async () => {
			fakeSearch([[file('b.txt', 302, 'e9', now - 5)]]);
			const state: IDataObject = watched();

			const { result } = await poll(state, { file: { mode: 'id', value: '302' } });

			expect(result).toBeNull();
			expect(state).toEqual({ watch: 'file:id:302', key: '302:e9' });
		});
	});

	describe('errors', () => {
		const failure = async (promise: Promise<unknown>) => {
			try {
				await promise;
			} catch (error) {
				return error as NodeOperationError;
			}
			throw new Error('expected the poll to fail');
		};

		it('reports a missing folder as a configuration problem', async () => {
			vi.mocked(readFolder).mockRejectedValueOnce(apiError('404'));

			const error = await failure(poll({}));

			expect(error).toBeInstanceOf(NodeOperationError);
			expect(error.message).toBe('The folder "/Finance" does not exist');
			expect(error.failure).toEqual({ cause: 'configuration-invalid' });
		});

		it('reports a file path as a configuration problem', async () => {
			fakeFolder({ resourceType: '<d:resourcetype/>' });

			const error = await failure(poll({}));

			expect(error.message).toBe('"/Finance" is a file, not a folder');
			expect(error.failure).toEqual({ cause: 'configuration-invalid' });
		});

		it('passes other folder errors through without a cause', async () => {
			const rejected = apiError('500');
			vi.mocked(readFolder).mockRejectedValueOnce(rejected);

			const error = await failure(poll({}));

			expect(error).toBe(rejected);
			expect(error.failure).toBeUndefined();
		});

		it('names the version floor when Nextcloud rejects the search', async () => {
			fakeFolder();
			const rejected = apiError('400');
			vi.mocked(searchFiles).mockRejectedValueOnce(rejected);

			const error = await failure(poll({ watch: 'folder:/Finance', since: now - 60, seen: [] }));

			expect(error.message).toBe(
				'Nextcloud rejected the search. This Nextcloud version may be too old for this trigger',
			);
			expect(error.description).toContain('On Nextcloud 33 it needs 33.0.1 or later');
			expect(error.failure).toEqual({ cause: 'configuration-invalid' });
			expect(error.cause).toBe(rejected);
		});

		it('passes other search errors through unchanged', async () => {
			fakeFolder();
			const rejected = apiError('500');
			vi.mocked(searchFiles).mockRejectedValueOnce(rejected);

			const error = await failure(poll({ watch: 'folder:/Finance', since: now - 60, seen: [] }));

			expect(error).toBe(rejected);
		});

		it('fails when the server sends no Date header', async () => {
			fakeFolder({ headers: {} });

			const error = await failure(poll({}));

			expect(error.message).toBe('Nextcloud sent no valid Date header');
		});
	});
});
