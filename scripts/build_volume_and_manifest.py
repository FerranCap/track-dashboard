"""Rebuild session volumes and synchronize their query manifest entries."""
import argparse
import json
import os
import tempfile
from pathlib import Path

from build_query_data import digest, encode, metrics_dependency
from build_session_volume import build as build_volume

ROOT = Path(__file__).resolve().parents[1]


def build(root=ROOT, check=False):
    build_volume(root=root, check=check)
    target = root / 'data/generated/manifest.json'
    manifest = json.loads(target.read_text(encoding='utf-8'))
    result = {**manifest, 'files': dict(manifest['files']),
              'dependencies': dict(manifest['dependencies'])}
    for section in ('files', 'dependencies'):
        result[section] = {name: value for name, value in result[section].items()
                           if not name.startswith('metrics/')}
    for path in sorted((root / 'data/generated/metrics').glob('*.json')):
        raw = path.read_bytes()
        name = f'metrics/{path.name}'
        result['files'][name] = digest(raw)
        result['dependencies'][name] = metrics_dependency(json.loads(raw))
    content = encode(result)
    if target.read_bytes() != content:
        if check:
            raise ValueError('Session-volume manifest entries are stale')
        with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(content)
        try:
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    build(check=parser.parse_args().check)
