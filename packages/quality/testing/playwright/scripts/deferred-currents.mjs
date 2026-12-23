import { createRequire } from 'node:module';

export default class DeferredCurrents {
	events = [];

	constructor(options) {
		if (!process.env.CURRENTS_RECORD_KEY) return;
		const { default: Currents } = createRequire(import.meta.url)('@currents/playwright');
		this.reporter = new Currents({
			...options,
			projectId: process.env.CURRENTS_PROJECT_ID,
			recordKey: process.env.CURRENTS_RECORD_KEY,
			ciBuildId: process.env.CURRENTS_CI_BUILD_ID,
		});
		for (const method of [
			'onTestBegin',
			'onTestEnd',
			'onStepBegin',
			'onStepEnd',
			'onStdOut',
			'onStdErr',
			'onError',
		]) {
			this[method] = (...args) => {
				this.events.push([method, args]);
			};
		}
	}

	version() {
		return 'v2';
	}

	onConfigure(config) {
		this.reporter?.onConfigure(config);
	}

	preprocess(params) {
		return this.reporter?.preprocess(params);
	}

	onBegin(suite) {
		this.suite = suite;
	}

	async onEnd(result) {
		if (!this.reporter) return;
		const tests = this.suite?.allTests();
		if (!tests?.length) return;
		try {
			this.reporter.onBegin(this.suite);
			const attemptsByTest = new Map(
				tests.map((t) => [t, Object.create(t, { results: { value: [] } })]),
			);
			for (const [method, args] of this.events) {
				const index = method === 'onStdOut' || method === 'onStdErr' ? 1 : 0;
				const currentTest = attemptsByTest.get(args[index]);
				if (currentTest) {
					if (method === 'onTestBegin') currentTest.results.push(args[1]);
					args[index] = currentTest;
				}
				this.reporter[method](...args);
			}
			const outcome = await this.reporter.onEnd(result);
			if (outcome?.status === 'failed' && result.status === 'passed') return { status: 'failed' };
		} catch (error) {
			console.error('Currents reporting failed:', error);
			if (result.status === 'passed') return { status: 'failed' };
		} finally {
			this.events = [];
		}
	}

	onExit() {
		return this.reporter?.onExit();
	}
}
