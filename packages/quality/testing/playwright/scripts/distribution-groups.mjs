// @ts-check

function isStringArray(value) {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function buildDistributionSpecs(report) {
	if (typeof report !== 'object' || report === null || !Array.isArray(report.specs)) {
		throw new Error('Playwright returned invalid spec data');
	}

	return report.specs
		.map((spec) => {
			if (
				typeof spec !== 'object' ||
				spec === null ||
				typeof spec.path !== 'string' ||
				!isStringArray(spec.capabilities) ||
				!isStringArray(spec.services) ||
				!isStringArray(spec.fixturePools) ||
				spec.fixturePools.length === 0
			) {
				throw new Error('Playwright returned an invalid spec entry');
			}
			return {
				path: spec.path,
				capabilities: [...spec.capabilities].sort(),
				services: [...spec.services].sort(),
				fixturePools: [...spec.fixturePools].sort(),
			};
		})
		.sort((a, b) => a.path.localeCompare(b.path));
}

export function filterDistributionSpecs(specs, runnableSpecs, quarantinedSpecs) {
	const runnable = new Set(runnableSpecs);
	return specs.filter((spec) => runnable.has(spec) && !quarantinedSpecs.has(spec));
}
