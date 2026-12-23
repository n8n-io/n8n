import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { default: Currents } = require('@currents/playwright');
// Each active reporter installs a cancellation listener until onEnd settles.
const maxActive = 8;

// Keep the original TestCase objects so retries, steps and attachments stay intact.
// Never remove tests from the suite that other reporters or the dispatcher use.
function batchSuite(suite, ids) {
	const entries = suite.entries().flatMap((entry) => {
		if (entry.type === 'test') return ids.has(entry.id) ? [entry] : [];
		const child = batchSuite(entry, ids);
		return child.entries().length ? [child] : [];
	});
	return Object.create(suite, {
		entries: { value: () => entries },
		suites: { value: entries.filter((e) => e.type !== 'test') },
		tests: { value: entries.filter((e) => e.type === 'test') },
		allTests: { value: () => entries.flatMap((e) => (e.type === 'test' ? [e] : e.allTests())) },
	});
}

export default class BatchCurrents {
	pending = new Set();
	failed = false;
	constructor(options) {
		this.options = {
			...options,
			projectId: process.env.CURRENTS_PROJECT_ID,
			recordKey: process.env.CURRENTS_RECORD_KEY,
			ciBuildId: process.env.CURRENTS_CI_BUILD_ID,
		};
	}
	version() {
		return 'v2';
	}
	onConfigure(config) {
		this.config = config;
		// FullConfig is shared by this invocation's reporter and dispatcher, not by workers.
		config[Symbol.for('n8n.batchCurrents')] = this;
		this.current = this.createReporter();
	}
	createReporter() {
		const reporter = new Currents(this.options);
		reporter.onConfigure(this.config);
		return reporter;
	}
	preprocess(params) {
		return this.current.preprocess(params);
	}
	onBegin(suite) {
		this.suite = suite;
	}
	async nextBatch(tests) {
		if (this.active) this.closeBatch();
		if (!tests.length) return;
		if (this.pending.size >= maxActive) await Promise.race(this.pending);
		const view = batchSuite(this.suite, new Set(tests.map((t) => t.id)));
		if (view.allTests().length !== tests.length) throw Error('Missing tests in Currents batch');
		this.current ??= this.createReporter();
		this.active = { tests, startTime: new Date() };
		this.current.onBegin(view);
	}
	closeBatch(status) {
		const { tests, startTime } = this.active;
		const reporter = this.current;
		this.active = undefined;
		this.current = undefined;
		const result = {
			startTime,
			duration: Date.now() - startTime,
			status: status ?? (tests.some((t) => t.outcome() === 'unexpected') ? 'failed' : 'passed'),
		};
		const closing = reporter
			.onEnd(result)
			.then((outcome) => {
				if (outcome?.status === 'failed') this.failed = true;
			})
			.catch((error) => {
				this.failed = true;
				console.error('Currents batch failed:', error);
			})
			.finally(() => this.pending.delete(closing));
		this.pending.add(closing);
		this.last = reporter;
	}
	async onEnd(result) {
		if (this.active) this.closeBatch(result.status);
		await Promise.all(this.pending);
		if (this.failed && result.status === 'passed') return { status: 'failed' };
	}
	async onExit() {
		// Currents removes process-wide fixture markers here. Do this only once.
		await (this.last ?? this.current)?.onExit();
	}
	onTestBegin(...args) {
		this.current.onTestBegin(...args);
	}
	onTestEnd(...args) {
		this.current.onTestEnd(...args);
	}
	onStepBegin(...args) {
		this.current.onStepBegin(...args);
	}
	onStepEnd(...args) {
		this.current.onStepEnd(...args);
	}
	onStdOut(...args) {
		this.current?.onStdOut(...args);
	}
	onStdErr(...args) {
		this.current?.onStdErr(...args);
	}
	onError(...args) {
		this.current?.onError(...args);
	}
}
