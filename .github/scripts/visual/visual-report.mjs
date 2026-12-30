/**
 * Writes the visual report: one HTML page with the images of each changed and new
 * screenshot. The PR comment links each entry to its place on the page.
 *
 * The page has all images inside it, because GitHub shows an artifact in the
 * browser only when the artifact is one file that is not zipped.
 *
 * Env: DIFF_ARTIFACT_DIR, which `compare-visual.mjs` filled, and REPORT_FILE.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { ensureEnvVar } from '../github-helpers.mjs';
import { RESULT_FILE, componentOf } from './compare-visual.mjs';

const IMAGES = { 'diff.png': 'Changed pixels', 'base.png': 'Before', 'head.png': 'After' };

const STYLE = `
body { margin: 0; padding: 24px; background: #f6f8fa; color: #1f2328; font: 14px/1.5 system-ui, sans-serif; }
a { color: #0969da; }
section { display: none; margin: 0 0 24px; padding: 16px; border: 1px solid #d1d9e0; border-radius: 8px; background: #fff; }
/* A link to one entry shows only that entry. */
body:not(:has(:target)) section, section:target { display: block; }
h2 { margin: 0; font-size: 18px; }
p { margin: 0 0 16px; color: #59636e; overflow-wrap: anywhere; }
figure { margin: 0 0 16px; }
figcaption { margin: 0 0 4px; font-weight: 600; }
img { max-width: 100%; border: 1px solid #d1d9e0; }
`;

/** @typedef {import('./compare-visual.mjs').ShotDescription} ShotDescription */

/**
 * The number of each screenshot, which is its anchor on the page. A number keeps
 * the many links in the comment short.
 *
 * @param {Pick<import('./compare-visual.mjs').VisualResult, 'changed' | 'new'>} result
 * @returns {Map<ShotDescription, number>}
 */
export const numberShots = (result) =>
	new Map([...result.changed, ...result.new].map((shot, index) => [shot, index + 1]));

/** @param {string} text */
const escapeHtml = (text) =>
	text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** @param {ShotDescription} shot @param {number} number @param {string} artifactDir */
function renderShot(shot, number, artifactDir) {
	const title = [componentOf(shot.file), shot.story, shot.state, shot.theme].filter(Boolean);
	const folder = path.join(shot.file, shot.name);
	const figures = Object.entries(IMAGES)
		.filter(([file]) => existsSync(path.join(artifactDir, folder, file)))
		.map(([file, caption]) => {
			const data = readFileSync(path.join(artifactDir, folder, file), 'base64');
			return `<figure><figcaption>${caption}</figcaption><img alt="${caption}" src="data:image/png;base64,${data}"></figure>`;
		});
	return `<section id="${number}">
<h2>${escapeHtml(title.join(' · '))}</h2>
<p>${escapeHtml(shot.difference || 'New screenshot')}<br>${escapeHtml(folder)}</p>
${figures.join('\n')}
</section>`;
}

export function main() {
	const artifactDir = ensureEnvVar('DIFF_ARTIFACT_DIR');
	const result = JSON.parse(readFileSync(path.join(artifactDir, RESULT_FILE), 'utf8'));
	const shots = [...numberShots(result)];
	writeFileSync(
		ensureEnvVar('REPORT_FILE'),
		`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width">
<title>Visual test report</title>
<style>${STYLE}</style>
</head>
<body>
<p><a href="#">Show all ${shots.length} screenshots</a></p>
${shots.map(([shot, number]) => renderShot(shot, number, artifactDir)).join('\n')}
</body>
</html>
`,
	);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	main();
}
