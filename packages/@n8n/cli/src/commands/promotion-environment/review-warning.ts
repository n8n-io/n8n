export const GENERIC_GIT_REVIEW_WARNING =
	'Warning: createBranchOnPromotion has no effect with a git provider. Promotion reviews need a gitlab provider. This environment pushes to the base branch.';

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null;

/** True when a saved environment has the review setting on with a provider that has no reviews. */
export function hasReviewSettingWithoutEffect(environment: unknown): boolean {
	if (!isRecord(environment)) return false;
	const { provider, settings } = environment;
	return (
		isRecord(provider) &&
		provider.type === 'git' &&
		isRecord(settings) &&
		settings.createBranchOnPromotion === true
	);
}
