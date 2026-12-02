import os
import stat
import sys


def validate(root, directory):
    with os.scandir(directory) as entries:
        for entry in entries:
            info = entry.stat(follow_symlinks=False)
            if stat.S_ISDIR(info.st_mode):
                validate(root, entry.path)
            elif stat.S_ISLNK(info.st_mode):
                target = os.readlink(entry.path)
                relative = os.path.normpath(os.path.join(directory, target))
                resolved = os.path.realpath(entry.path, strict=True)
                if os.path.isabs(target) or any(
                    os.path.commonpath((root, path)) != root
                    for path in (relative, resolved)
                ):
                    raise ValueError(f"Symlink leaves the bundle: {entry.path}")
            elif stat.S_ISREG(info.st_mode):
                if info.st_size:
                    with open(entry.path, "rb") as file:
                        if os.lseek(file.fileno(), 0, os.SEEK_HOLE) < info.st_size:
                            raise ValueError(f"Sparse file: {entry.path}")
            else:
                raise ValueError(f"Unsupported file type: {entry.path}")


root = os.path.realpath(sys.argv[1])
try:
    validate(root, root)
except (ValueError, OSError) as error:
    sys.exit(str(error))
