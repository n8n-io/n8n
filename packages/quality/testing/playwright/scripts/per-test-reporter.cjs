const { mkdirSync, writeFileSync } = require('node:fs');
const { relative, sep } = require('node:path');

// Collect identities and timings only. Do not export Playwright attachments or environment data.
module.exports = class PerTestReporter {
	onBegin(_config, suite) {
		this.tests = suite.allTests();
	}
	onEnd() {
		const rows = this.tests.map((test) => {
			let grouped = false;
			for (let suite = test.parent; suite; suite = suite.parent) {
				if (
					suite._parallelMode === 'serial' ||
					suite._hooks?.some((h) => h.type === 'beforeAll' || h.type === 'afterAll')
				)
					grouped = true;
			}
			const result = test.results.at(-1);
			return {
				id: test.id,
				file: relative(process.cwd(), test.location.file).split(sep).join('/'),
				line: test.location.line,
				title: test.titlePath().slice(3),
				grouped,
				status: result?.status ?? 'not-run',
				attempts: test.results.length,
				duration: result?.duration ?? 0,
			};
		});
		mkdirSync('coverage/by-spec', { recursive: true });
		writeFileSync('coverage/by-spec/cases.json', JSON.stringify(rows));
	}
};
