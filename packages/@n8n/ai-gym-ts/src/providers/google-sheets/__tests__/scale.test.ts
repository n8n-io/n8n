import { TenantStore } from '../../../core/store';
import { createAiGym, type Gym, type GymResponse, type RequestHandler } from '../../../index';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const BATCH = 2_000;
const CHECKPOINTS = [1_000, 10_000, 100_000];

/** The calls to the store of the tenant while `run` runs: the work of one request. */
async function storeCalls(run: () => Promise<GymResponse | undefined>) {
	const spies = (['get', 'put', 'delete', 'list', 'count'] as const).map((method) =>
		vi.spyOn(TenantStore.prototype, method),
	);
	try {
		const reply = await run();
		expect(reply?.statusCode).toBe(200);
		return spies.reduce((total, spy) => total + spy.mock.calls.length, 0);
	} finally {
		for (const spy of spies) spy.mockRestore();
	}
}

describe('Google Sheets at scale', () => {
	let gym: Gym;

	afterEach(() => gym.close());

	it('keeps the work of an append and of a range read flat up to 100,000 rows', async () => {
		gym = await createAiGym({
			enabledProviders: ['google-sheets'],
			limits: {
				maxRecordsPerTenant: 200_000,
				maxBytesPerTenant: Number.POSITIVE_INFINITY,
				maxBytes: Number.POSITIVE_INFINITY,
			},
		});
		const tenant = await gym.createTenant({ id: 'scale' });
		const { token } = await tenant.mintCredential('google-sheets');
		const call: RequestHandler = tenant.requestHandler({ services: ['google-sheets'] });
		const api = async (method: string, url: string, body?: unknown) => {
			const reply = await call({
				method,
				url,
				headers: { authorization: `Bearer ${token}` },
				body,
			});
			if (!reply) throw new Error(`No reply to ${method} ${url}`);
			return reply;
		};
		const created = await api('POST', SHEETS, { properties: { title: 'Big' } });
		const id = (created.body as { spreadsheetId: string }).spreadsheetId;
		const append = async (values: unknown[][]) =>
			await api('POST', `${SHEETS}/${id}/values/Sheet1!A:C:append?valueInputOption=RAW`, {
				values,
			});

		const work: Array<{ rows: number; append: number; read: number }> = [];
		let rows = 0;
		for (const checkpoint of CHECKPOINTS) {
			while (rows < checkpoint) {
				const size = Math.min(BATCH, checkpoint - rows);
				const batch = Array.from({ length: size }, (_, at) => [
					`row ${rows + at + 1}`,
					rows + at,
					true,
				]);
				expect((await append(batch)).statusCode).toBe(200);
				rows += size;
			}
			const appendWork = await storeCalls(async () => await append([['last', rows, false]]));
			rows++;
			const range = encodeURIComponent(`Sheet1!A${rows - 9}:C${rows}`);
			const readWork = await storeCalls(
				async () => await api('GET', `${SHEETS}/${id}/values/${range}`),
			);
			const columnsWork = await storeCalls(
				async () => await api('GET', `${SHEETS}/${id}/values/${range}?majorDimension=COLUMNS`),
			);
			// A read by columns reads each row once, as a read by rows does.
			expect(columnsWork).toBe(readWork);
			work.push({ rows, append: appendWork, read: readWork });
		}

		const read = await api(
			'GET',
			`${SHEETS}/${id}/values/${encodeURIComponent(`Sheet1!A${rows}:C${rows}`)}`,
		);
		expect((read.body as { values: unknown[][] }).values).toEqual([
			['last', String(rows - 1), 'FALSE'],
		]);
		const [first, ...rest] = work;
		for (const point of rest) {
			expect(point.append).toBe(first.append);
			expect(point.read).toBe(first.read);
		}
	}, 60_000);
});
