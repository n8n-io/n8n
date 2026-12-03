/** Turns a manifest group such as `pull_request` into a label such as `Pull request`. */
export function groupLabel(group: string): string {
	const text = group.replace(/_/g, ' ');
	return text.charAt(0).toUpperCase() + text.slice(1);
}
