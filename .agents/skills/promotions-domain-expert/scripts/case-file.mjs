#!/usr/bin/env node
// Builds the case file for the promotions domain expert: the known decisions on the changed
// files, the "Do not flag" rules for their paths, the claims of other reviewers and a cut diff.
// It makes no model call. It prints the case file to stdout and its size to stderr.
//
// Usage:
//   node scripts/case-file.mjs --branch <ref> [--base origin/master]
//   node scripts/case-file.mjs --pr <number>
// Options:
//   --claims <file.json>   claims of other reviewers: [{ "file": "...", "line": 1, "claim": "..." }]
//   --max-diff-lines <n>   diff lines for each file that has decisions, default 80
//   --max-decisions <n>    default 50; decisions on the file itself first
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const references = join(dirname(fileURLToPath(import.meta.url)), '../references');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const run = (cmd, cmdArgs) => execFileSync(cmd, cmdArgs, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

// 1. The diff and the commit subjects.
const pr = opt('pr');
const branch = opt('branch');
if (!pr && !branch) throw new Error('Pass --branch <ref> or --pr <number>.');
let diff;
let subjects;
let label;
if (pr) {
  label = `PR #${pr}`;
  diff = run('gh', ['pr', 'diff', pr, '--repo', 'n8n-io/n8n']);
  subjects = run('gh', ['pr', 'view', pr, '--repo', 'n8n-io/n8n', '--json', 'title,commits', '--jq', '[.title] + [.commits[].messageHeadline] | join("\n")']);
} else {
  const base = run('git', ['merge-base', opt('base', 'origin/master'), branch]).trim();
  label = `branch ${branch}`;
  diff = run('git', ['diff', base, branch]);
  subjects = run('git', ['log', '--format=%s', `${base}..${branch}`]);
}

// Generated specs and snapshots carry no decisions.
const fileDiffs = new Map();
for (const chunk of diff.split(/^(?=diff --git )/m)) {
  const path = chunk.match(/^diff --git a\/\S+ b\/(\S+)/)?.[1];
  if (path && !/\.generated\.yml$|\.snap$/.test(path)) fileDiffs.set(path, chunk);
}
const files = [...fileDiffs.keys()];

// 2. Known decisions on the changed files: the exact path, or a folder section that covers it.
const sections = readFileSync(join(references, 'known-decisions.md'), 'utf8').split(/\n(?=## )/).slice(1);
const oneLine = (text, max) => {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max) + '…' : flat;
};
const decisions = [];
for (const section of sections) {
  const [header, ...body] = section.split('\n');
  const key = header.slice(3).trim();
  const covers = (file) => file === key || (key.endsWith('/**') && file.startsWith(key.slice(0, -2)));
  const matched = files.filter(covers);
  if (!matched.length) continue;
  const text = body.join('\n');
  for (const entry of text.split(/\n(?=- \*\*)/).filter((e) => e.startsWith('- **'))) {
    const m = entry.match(/^- \*\*(.+?)\*\* — \[#(\d+)\]\([^)]*\), (\S+), raised by ([^.]+)\.\n\s+- Claim: (.*)\n\s+- Why: (.*)/);
    if (!m) continue;
    decisions.push({ key, files: matched, decision: m[1], pr: m[2], date: m[3], claim: m[5], why: m[6] });
  }
}
// Decisions on the file itself come first, then folder decisions. Newest first within each.
const isFolder = (d) => d.key.endsWith('/**');
decisions.sort((a, b) => isFolder(a) - isFolder(b) || b.date.localeCompare(a.date));
const kept = decisions.slice(0, Number(opt('max-decisions', 50)));
kept.forEach((d, i) => (d.id = `K${i + 1}`));

// 3. "Do not flag" rules of the rule files whose Applies to line covers a changed file.
const globToRegex = (glob) =>
  new RegExp(
    '^' +
      glob
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*\//g, '\u0000')
        .replace(/\*\*/g, '\u0001')
        .replace(/\*/g, '[^/]*')
        .replace(/\u0000/g, '(.*/)?')
        .replace(/\u0001/g, '.*') +
      '$',
  );
const doNotFlag = [];
for (const name of readdirSync(join(references, 'rules')).filter((n) => n.endsWith('.md') && n !== 'checks.md')) {
  const text = readFileSync(join(references, 'rules', name), 'utf8');
  const globs = [...(text.match(/^Applies to: (.*)$/m)?.[1] ?? '').matchAll(/`([^`]+)`/g)].map((g) => globToRegex(g[1]));
  // A file without globs (general.md) applies everywhere.
  if (globs.length && !files.some((file) => globs.some((re) => re.test(file)))) continue;
  const part = text.split('## Do not flag')[1] ?? '';
  for (const line of part.split('\n').filter((l) => l.startsWith('- '))) {
    doNotFlag.push(`${line.replace(/ \(\d+ PRs:.*\)$/, '')} [${name}]`);
  }
}

// 4. One bundle.
const maxLines = Number(opt('max-diff-lines', 80));
// Only files with a decision on the file itself send a diff. A folder decision covers too many
// files, and test files rarely change the premise of a decision.
const touched = [...new Set(kept.filter((d) => !d.key.endsWith('/**')).map((d) => d.key))].filter(
  (file) => fileDiffs.has(file) && !/(\.test\.ts|__tests__\/)/.test(file),
);
const claims = opt('claims') ? JSON.parse(readFileSync(opt('claims'), 'utf8')) : [];
const bundle = [
  `# Case: ${label}`,
  '',
  '## Commits',
  subjects.trim(),
  '',
  '## Changed files',
  files.join('\n'),
  '',
  '## Known decisions on the changed files',
  ...kept.map((d) => `${d.id} | ${d.decision} | #${d.pr} | ${d.date} | ${d.key}\n  Claim: ${oneLine(d.claim, 200)}\n  Why: ${oneLine(d.why, 260)}`),
  '',
  '## Do not flag rules for these paths',
  ...doNotFlag,
  '',
  '## Claims of other reviewers',
  claims.length ? claims.map((c, i) => `C${i + 1} | ${c.file}:${c.line ?? ''} | ${c.claim}`).join('\n') : 'none',
  '',
  '## Diff of the files that have known decisions',
  ...touched.map((file) => {
    const lines = fileDiffs.get(file).split('\n');
    return lines.length > maxLines ? [...lines.slice(0, maxLines), `[… ${lines.length - maxLines} more lines cut]`].join('\n') : lines.join('\n');
  }),
].join('\n');

console.log(bundle);
console.error(`${files.length} files, ${kept.length} of ${decisions.length} decisions, ${doNotFlag.length} do-not-flag rules, ${bundle.length} chars (~${Math.round(bundle.length / 4)} tokens)`);
