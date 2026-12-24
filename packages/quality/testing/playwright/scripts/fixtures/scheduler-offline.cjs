const { appendFileSync } = require('node:fs');
const { gunzipSync } = require('node:zlib');
const emit = (event) => appendFileSync('currents.jsonl', JSON.stringify(event) + '\n');
let id = 0;
let pool;
const stdoutUploads = new Set();
globalThis.fetch = async (input, options) => {
	const { pathname: path, hostname } = new URL(input);
	if (hostname === 'oidc.invalid') return Response.json({ value: 'identity' });
	if (hostname === 'github.invalid') {
		if (process.env.MODE === 'expired')
			return Response.json({ jobs: [{ name: 'E2E', conclusion: 'skipped' }] });
		const jobs = [
			{
				name: 'E2E / Shard 1',
				conclusion: process.env.MODE === 'expired-both' ? 'failure' : 'success',
			},
			{ name: 'E2E / Shard 2', conclusion: 'failure' },
			{
				name: 'E2E / Check scheduled specs',
				conclusion: process.env.MODE === 'expired-complete' ? 'success' : 'failure',
			},
		];
		return Response.json({ jobs });
	}
	if (path === '/webhook/failed-specs')
		return Response.json({ intersection: ['a.spec.js', 'c.spec.js'] });
	if (path === '/api/v1/ci/scheduler/retry') {
		const { run, runner, attempt } = JSON.parse(options.body);
		if (process.env.MODE.startsWith('expired'))
			return Response.json({ error: 'Unknown run' }, { status: 400 });
		if (run !== 'test-run' || runner !== 'shard-2' || attempt !== 1) throw Error('wrong lookup');
		return Response.json({
			specs: ['b.spec.js', 'c.spec.js'],
			complete: process.env.MODE === 'retry',
		});
	}
	if (path === '/api/v1/ci/scheduler/next') {
		const { manifest, completed, runner, run } = JSON.parse(options.body);
		if (run !== 'test-run' || runner !== 'shard-2') throw Error('wrong identity');
		if (manifest) {
			if (Object.keys(manifest).sort().join(',') !== 'a.spec.js,b.spec.js,c.spec.js')
				throw Error('wrong selection');
			pool = manifest['b.spec.js'].pool;
			emit({ pool });
		}
		if (completed && process.env.MODE === 'lost')
			return Response.json({ error: 'Unknown run' }, { status: 400 });
		const file = completed ? (completed.id === 'b.spec.js' ? 'c.spec.js' : null) : 'b.spec.js';
		return Response.json({
			leaseMs: 60000,
			batch: file && { id: file, runner, pool, specs: [file] },
		});
	}
	const bytes = Buffer.from(await new Response(options.body).arrayBuffer());
	if (path.startsWith('/upload/')) {
		if (stdoutUploads.has(path)) {
			const text = (bytes[0] === 31 ? gunzipSync(bytes) : bytes).toString();
			emit({ stdout: text.match(/stdout-[bc][.]spec[.]js/)?.[0] ?? 'missing' });
		}
		if (bytes.toString().startsWith('attempt-')) emit({ attachment: bytes.toString() });
		return Response.json({});
	}
	const data = bytes.length ? JSON.parse(bytes[0] === 31 ? gunzipSync(bytes) : bytes) : {};
	if (path === '/runs/v1') {
		emit({ inventory: data.fullTestSuite.flatMap((p) => p.tests).length });
		return Response.json({
			runId: 'offline',
			groupId: 'offline',
			machineId: data.machineId,
			runUrl: 'http://127.0.0.1:1/local',
		});
	}
	if (path.endsWith('/instances/v1')) {
		emit({ machine: data.machineId, spec: data.spec });
		return Response.json({ instanceId: 'spec-' + ++id, claimedCount: 1 });
	}
	if (path.startsWith('/artifacts/')) {
		const uploadPath = '/upload/' + ++id;
		if (data.name === 'stdout') stdoutUploads.add(uploadPath);
		return Response.json({ uploadUrl: 'http://127.0.0.1:1' + uploadPath });
	}
	const recordId = path === '/test-record' ? 'record-' + ++id : path.split('/').pop();
	if (path === '/test-record') emit({ record: data.testId });
	if (path.startsWith('/test-record'))
		emit({ recordId, final: data._d && data.attempts.map((a) => a.status) });
	return Response.json({ recordId });
};
