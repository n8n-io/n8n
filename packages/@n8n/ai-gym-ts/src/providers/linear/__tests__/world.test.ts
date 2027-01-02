import type { ServiceDefinition } from '../../../core/service';
import type { StoredRecord } from '../../../core/store';
import { Gym, type Tenant } from '../../../index';
import {
	addIssue,
	defaultState,
	eachIssueNewestFirst,
	findIssue,
	issueIndex,
	KIND,
	LABEL,
	linearSeedRecords,
	newIssue,
	STATES,
	str,
	TEAM,
	unindexIssue,
	uuid,
	VIEWER,
	viewer,
} from '../world';

/** A service on the Linear world: each request runs one operation of `world.ts`. */
const worldService: ServiceDefinition = {
	slug: 'linear',
	hosts: ['world.linear.test'],
	tokenPrefix: 'lin_api_',
	seedRecords: linearSeedRecords,
	mintCredential: (_context, token) => ({ service: 'linear', token }),
	handle(context, request) {
		const fields = request.fields ?? {};
		const now = '2026-12-11T00:00:00.000Z';
		let body: unknown;
		if (fields.op === 'create') {
			const team = context.store.list(KIND.team)[0];
			const issue = newIssue(context, team, viewer(context)?.id, now);
			issue.title = fields.title;
			addIssue(context, issue);
			body = issue;
		} else if (fields.op === 'find') {
			body = findIssue(context, str(fields.ref)) ?? null;
		} else if (fields.op === 'delete') {
			const issue = findIssue(context, str(fields.ref));
			if (issue) {
				context.store.delete(KIND.issue, str(issue.id));
				unindexIssue(context, issue);
			}
			body = { deleted: issue !== undefined };
		} else if (fields.op === 'index') {
			const index = issueIndex(context);
			body = { order: index.order, position: Object.fromEntries(index.position) };
		} else {
			const titles: unknown[] = [];
			eachIssueNewestFirst(
				context,
				(issue) => titles.length < Number(fields.limit ?? 50) && titles.push(issue.title) > 0,
			);
			body = { titles, defaultState: defaultState(context, context.store.list(KIND.team)[0].id) };
		}
		return { response: { statusCode: 200, headers: {}, body }, eventType: 'world', ok: true };
	},
	replyWithoutTenant: () => ({ statusCode: 401, headers: {}, body: {} }),
	stateView: (context) => ({
		org: context.store.get(KIND.meta, 'org'),
		users: context.store.list(KIND.user),
		teams: context.store.list(KIND.team),
		states: context.store.list(KIND.state),
		labels: context.store.list(KIND.label),
	}),
};

describe('the Linear world', () => {
	let gym: Gym;
	let tenant: Tenant;

	beforeEach(async () => {
		gym = await Gym.create({ services: [worldService] });
		tenant = await gym.createTenant({ id: 'linear-world' });
	});

	afterEach(() => gym.close());

	const run = async (fields: Record<string, unknown>) =>
		(
			await tenant.requestHandler({ services: ['linear'] })({
				method: 'POST',
				url: 'https://world.linear.test/',
				headers: { 'content-type': 'application/json' },
				body: fields,
			})
		)?.body as Record<string, unknown> & StoredRecord;

	it('seeds one organization, the viewer, a team with its states, and a label', async () => {
		const state = await tenant.state('linear');

		expect(state.org).toMatchObject({ name: 'Acme', urlKey: 'acme' });
		expect(state.users).toEqual([
			expect.objectContaining({ name: VIEWER.name, email: VIEWER.email, admin: true }),
		]);
		expect(state.teams).toEqual([expect.objectContaining({ key: TEAM.key, issueCount: 0 })]);
		const states = state.states as StoredRecord[];
		expect(states.map((record) => record.name)).toEqual(STATES.map((record) => record.name));
		expect(states.map((record) => record.position)).toEqual([0, 1, 2, 3, 4]);
		expect(state.labels).toEqual([expect.objectContaining({ name: LABEL.name })]);
	});

	it('gives the seed records the same IDs in each tenant', async () => {
		const other = await gym.createTenant({ id: 'other' });

		expect((await other.state('linear')).teams).toEqual((await tenant.state('linear')).teams);
	});

	it('numbers the issues of a team, starts them in the backlog, and finds them by ID or identifier', async () => {
		const first = await run({ op: 'create', title: 'First' });
		const second = await run({ op: 'create', title: 'Second' });

		expect(first).toMatchObject({ identifier: 'ENG-1', issueNumber: 1, title: 'First' });
		expect(second).toMatchObject({ identifier: 'ENG-2', issueNumber: 2 });
		expect(first.creatorId).toBe(uuid('linear-seed', 'User', VIEWER.email));
		const backlog = (await run({ op: 'list' })).defaultState as StoredRecord;
		expect(backlog).toMatchObject({ type: 'backlog' });
		expect(first.stateId).toBe(backlog.id);
		expect(await run({ op: 'find', ref: 'eng-2' })).toEqual(second);
		expect(await run({ op: 'find', ref: str(first.id) })).toEqual(first);
		expect(await run({ op: 'find', ref: str(first.id).toUpperCase() })).toEqual(first);
		expect(await run({ op: 'find', ref: 'ENG-3' })).toBeNull();
		expect((await tenant.state('linear')).teams).toEqual([
			expect.objectContaining({ issueCount: 2 }),
		]);
	});

	it('walks the issues newest first, stops when asked, and skips a deleted issue', async () => {
		for (const title of ['a', 'b', 'c']) await run({ op: 'create', title });

		expect((await run({ op: 'list' })).titles).toEqual(['c', 'b', 'a']);
		expect((await run({ op: 'list', limit: 2 })).titles).toEqual(['c', 'b']);
		expect((await run({ op: 'list', limit: 0 })).titles).toEqual([]);
		expect(await run({ op: 'delete', ref: 'ENG-2' })).toEqual({ deleted: true });
		expect((await run({ op: 'list' })).titles).toEqual(['c', 'a']);
		expect(await run({ op: 'find', ref: 'ENG-2' })).toBeNull();
	});

	it('removes a deleted issue from the index and keeps the positions of the others', async () => {
		const ids: string[] = [];
		for (const title of ['a', 'b', 'c']) ids.push(str((await run({ op: 'create', title })).id));

		await run({ op: 'delete', ref: 'ENG-1' });
		for (let cycle = 0; cycle < 5; cycle++) {
			const extra = await run({ op: 'create', title: 'extra' });
			await run({ op: 'delete', ref: str(extra.id) });
		}

		expect(await run({ op: 'index' })).toEqual({
			order: [ids[1], ids[2]],
			position: { [ids[1]]: 0, [ids[2]]: 1 },
		});
		expect((await run({ op: 'list' })).titles).toEqual(['c', 'b']);
	});

	it('keeps the issue count of the team when an issue does not fit', async () => {
		gym.close();
		gym = await Gym.create({ services: [worldService], limits: { maxBytesPerTenant: 64 * 1024 } });
		tenant = await gym.createTenant({ id: 'small' });

		const tooBig = await tenant.requestHandler({ services: ['linear'] })({
			method: 'POST',
			url: 'https://world.linear.test/',
			headers: { 'content-type': 'application/json' },
			body: { op: 'create', title: 'x'.repeat(100_000) },
		});

		expect(tooBig?.statusCode).toBe(507);
		expect((await tenant.state('linear')).teams).toEqual([
			expect.objectContaining({ issueCount: 0 }),
		]);
		expect(await run({ op: 'create', title: 'Fits' })).toMatchObject({ identifier: 'ENG-1' });
		expect((await run({ op: 'list' })).titles).toEqual(['Fits']);
	});

	it('derives a version 4 UUID from its parts', () => {
		const id = uuid('tenant', 'Issue', 'ENG', '1');

		expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
		expect(uuid('tenant', 'Issue', 'ENG', '1')).toBe(id);
		expect(uuid('tenant', 'Issue', 'ENG1', '')).not.toBe(id);
	});
});
