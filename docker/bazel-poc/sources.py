"""Pack the same native sources and pnpm dependencies as the n8n Dockerfile."""

import tarfile
from pathlib import Path

store = Path('compiled/node_modules/.pnpm')
poc = Path(__file__).parent


def normalize(entry):
    if {'node_modules', 'build'} & set(Path(entry.name).parts[1:]):
        return None
    if Path(entry.name).match('isolated-vm-*.tgz'):
        return None
    entry.uid = entry.gid = entry.mtime = 0
    entry.uname = entry.gname = ''
    entry.mode = 0o755 if entry.isdir() or entry.mode & 0o111 else 0o644
    return entry


def pack(target, package, *dependencies):
    # Fail if a new package version makes the source ambiguous.
    (modules,) = store.glob(package.replace('/', '+') + '@*/node_modules')
    with tarfile.open(poc / (target + '.tar'), 'w', dereference=True) as archive:
        for name in (package, *dependencies):
            dest = name if name == 'isolated-vm' else 'node_modules/' + name
            archive.add((modules / name).resolve(strict=True), dest, filter=normalize)


pack('ivm', 'isolated-vm')
pack('sqlite', 'sqlite3', 'node-addon-api', 'tar')
pack('kafka', '@confluentinc/kafka-javascript', 'nan')
