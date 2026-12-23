"""Measure each full-suite run. Keep only timings, counts and PNG hashes."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

mode = os.environ['VISUAL_BENCH_MODE']
rep = os.environ['REP']
tmp = Path(os.environ['RUNNER_TEMP'])
metrics = tmp / 'metrics'
refs = tmp / 'visual-references'
metrics.mkdir()
refs.mkdir()
os.environ['N8N_VISUAL_REFERENCE_DIR'] = str(refs)
os.environ['N8N_USER_FOLDER'] = str(tmp / 'user')
story = Path('packages/frontend/@n8n/storybook')
version = json.loads((story / 'node_modules/playwright/package.json').read_text())['version']
command = ['pnpm', '--filter', '@n8n/storybook']
if mode == 'native':
    browsers = Path('/opt/playwright-browsers')
    assert (browsers / '.playwright-version').read_text().strip() == version
    os.environ['PLAYWRIGHT_BROWSERS_PATH'] = str(browsers)
    print('Native browser cache:', version, sorted(p.name for p in browsers.iterdir()), flush=True)
    command += ['exec', 'node', 'node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.visual.config.ts']
else:
    assert mode == 'docker'
    image = re.search(r"mcr.microsoft.com/playwright:[^']+", (story / 'scripts/run-visual-tests.ts').read_text())[0]
    cached = subprocess.run(['docker', 'image', 'inspect', image], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    print('Docker image:', image, 'already cached:', cached, flush=True)
    command += ['test:visual']


def used_mib():
    # Measure the entire runner, including Docker processes outside the pnpm tree.
    fields = {line.split(':')[0]: int(line.split()[1]) for line in Path('/proc/meminfo').read_text().splitlines()}
    return (fields['MemTotal'] - fields['MemAvailable']) // 1024


def measure(phase):
    report = tmp / (phase + '.json')
    log = tmp / (phase + '.log')
    args = command + ['--reporter=default', '--reporter=json', '--outputFile.json=' + str(report)]
    if phase == 'baseline':
        args.append('-u')
    print('Start:', mode, rep, phase, flush=True)
    initial = peak = used_mib()
    start = time.monotonic()
    with log.open('w') as output:
        proc = subprocess.Popen(args, stdout=output, stderr=subprocess.STDOUT)
        while proc.poll() is None:
            peak = max(peak, used_mib())
            time.sleep(0.5)
    elapsed = round(time.monotonic() - start, 2)
    text = re.sub(r'\x1b\[[0-9;]*m', '', log.read_text(errors='replace'))
    print(text[-1800:], flush=True)
    data = json.loads(report.read_text()) if report.exists() else {}
    duration = re.search(r'Duration\s+([0-9.]+)s', text)
    pngs = sorted(refs.rglob('*.png'))
    row = dict(mode=mode, rep=rep, phase=phase, seconds=elapsed, exit=proc.returncode,
               vitest_s=float(duration[1]) if duration else None,
               initial_mib=initial, peak_mib=peak, delta_mib=peak-initial,
               files=len(data.get('testResults', [])), passed=data.get('numPassedTests'),
               failed=data.get('numFailedTests'), skipped=data.get('numPendingTests'), png=len(pngs),
               unhandled=bool(re.search(r'Vitest caught \d+ unhandled errors?', text)))
    print('BENCH', json.dumps(row), flush=True)
    (metrics / (phase + '.json')).write_text(json.dumps(row))
    if phase == 'baseline':
        hashes = {str(p.relative_to(refs)): hashlib.sha256(p.read_bytes()).hexdigest() for p in pngs}
        (metrics / 'hashes.json').write_text(json.dumps(hashes, sort_keys=True))
    if proc.returncode or row['unhandled'] or not row['passed'] or row['failed'] or not pngs:
        raise SystemExit('Incomplete render or comparison failure: ' + phase)
    return row


baseline = measure('baseline')
repeat = measure('compare')
assert all(baseline[key] == repeat[key] for key in ['files', 'passed', 'skipped', 'png'])
