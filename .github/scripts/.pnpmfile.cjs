// Override @cyclonedx/cdxgen's exact pin on undici 7.30.1 because pnpm v12
// ignores pnpm.overrides in package.json and --ignore-workspace skips pnpm-workspace.yaml.
module.exports = {
	hooks: {
		readPackage(pkg) {
			if (pkg.name === '@cyclonedx/cdxgen' && pkg.dependencies?.undici === '7.30.1') {
				pkg.dependencies.undici = '^7.30.5';
			}
			return pkg;
		},
	},
};
