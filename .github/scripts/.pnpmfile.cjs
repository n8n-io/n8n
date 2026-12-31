// Override exact pins in @cyclonedx/cdxgen because pnpm v12 ignores pnpm.overrides
// in package.json and --ignore-workspace skips pnpm-workspace.yaml.
module.exports = {
	hooks: {
		readPackage(pkg) {
			if (pkg.name === '@cyclonedx/cdxgen') {
				if (pkg.dependencies?.undici === '7.30.1') {
					pkg.dependencies.undici = '^7.30.5';
				}
				if (pkg.optionalDependencies?.jsonata === '2.2.2') {
					pkg.optionalDependencies.jsonata = '^2.3.1';
				}
			}
			return pkg;
		},
	},
};
