"""A strict, portable interchange boundary; no model/rig execution."""
import argparse
import hashlib
import json
import os
import re
import stat
import struct
import sys
from typing import Any
from pathlib import Path
from copy import deepcopy

class InvalidManifest(ValueError):
    pass

def require(ok, why):
    if not ok:
        raise InvalidManifest(why)

def fields(value, names, label):
    require(
        isinstance(value, dict)
        and set(value) == set(names.split()),
        f'{label}: unexpected/missing fields',
    )

def integer(v, lo=0, hi=8192):
    return type(v) is int and lo <= v <= hi

def pair(v):
    return isinstance(v, list) and len(v) == 2 and all((integer(x, 1) for x in v))

def unique_json(pairs):
    d = {}
    for k, v in pairs:
        require(k not in d, 'duplicate JSON key')
        d[k] = v
    return d

def valid_path(root, name):
    require(
        type(name) is str
        and len(name) <= 180
        and re.fullmatch('[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*\\.png', name),
        'invalid portable relative path',
    )
    for s in name.split('/'):
        require(
            s not in ('.', '..')
            and not s.endswith('.')
            and not re.fullmatch('(?i)(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\\..*)?', s),
            'unsafe path component',
        )
    p = root
    for s in name.split('/'):
        p = p / s
        st = p.lstat()
        require(
            not stat.S_ISLNK(st.st_mode)
            and not getattr(st, 'st_file_attributes', 0) & 1024,
            'symlink/reparse point forbidden',
        )
    require(
        p.resolve().is_relative_to(root)
        and p.is_file()
        and p.stat().st_size <= 64 * 1024 * 1024,
        'unsafe or oversized file',
    )
    return p

def asset(root, a, dims, rgba=False, budget: dict[str, Any] | None=None):
    fields(a, 'path sha256', 'asset')
    require(
        type(a['sha256']) is str
        and re.fullmatch('[a-f0-9]{64}', a['sha256']),
        'invalid digest',
    )
    p = valid_path(root, a['path'])
    before = p.lstat()
    fd = os.open(p, os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0))
    with os.fdopen(fd, 'rb') as f:
        opened = os.fstat(f.fileno())
        require(
            stat.S_ISREG(opened.st_mode)
            and os.path.samestat(before, opened),
            'asset changed or not regular',
        )
        require(opened.st_size <= 64 * 1024 * 1024, 'asset too large')
        identity = (opened.st_dev, opened.st_ino)
        if budget is not None:
            if opened.st_ino:
                require(identity not in budget['ids'], 'duplicate inode or hardlink')
                budget['ids'].add(identity)
            require(budget['bytes'] + opened.st_size <= BATCH_MAX, 'aggregate byte limit')
            budget['bytes'] += opened.st_size
        blob = f.read(opened.st_size + 1)
        after = os.fstat(f.fileno())
        require(
            len(blob) == opened.st_size
            and opened.st_mtime_ns == after.st_mtime_ns
            and opened.st_ctime_ns == after.st_ctime_ns
            and opened.st_size == after.st_size,
            'asset changed while reading',
        )
    require(hashlib.sha256(blob).hexdigest() == a['sha256'], 'digest mismatch')
    require(
        len(blob) >= 33
        and blob[:16] == b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR',
        'PNG header required',
    )
    w, h, bit, color, comp, filt, interlace = struct.unpack('>IIBBBBB', blob[16:29])
    require(
        [w, h] == dims
        and bit == 8
        and (color == 6 if rgba else color in (2, 6))
        and comp == filt == 0
        and interlace == 0,
        'PNG dimension/format mismatch',
    )
    if budget is not None and budget.get('capture') is not None:
        budget['capture'][a['path']] = blob
    return a['path'].casefold()
ROLES = set(
    'face eye_left eye_right hair_front hair_back mouth brow_left brow_right '
    'torso arm_left arm_right leg_left leg_right garment accessory background'.split()
)
PROVENANCE = {'observed', 'reconstructed', 'uncertain'}
BACKENDS = {'iki', 'cubism', 'psd'}
BATCH_MAX = 128 * 1024 * 1024
IKI_MIN = {'face', 'eye_left', 'eye_right', 'mouth'}

def validate(manifest, root, *, capture=None):
    raw_root = Path(root).absolute()
    st = raw_root.lstat()
    require(
        stat.S_ISDIR(st.st_mode)
        and not stat.S_ISLNK(st.st_mode)
        and not getattr(st, 'st_file_attributes', 0) & 1024,
        'root symlink/reparse forbidden',
    )
    root = raw_root.resolve(strict=True)
    fields(manifest, 'version source canvas coverage layers omissions backends', 'manifest')
    m = deepcopy(manifest)
    require(type(m['version']) is int and m['version'] == 2 and pair(m['canvas']), 'version/canvas')
    require(m['coverage'] in ('partial', 'full'), 'coverage')
    budget: dict[str, Any] = {'bytes': 0, 'ids': set(), 'capture': capture}
    seen = {asset(root, m['source'], m['canvas'], budget=budget)}
    roles = set()
    ids = set()
    zs = set()
    require(isinstance(m['layers'], list) and 0 < len(m['layers']) <= 128, 'layers')
    for layer in m['layers']:
        fields(layer, 'id role z placement asset provenance', 'layer')
        require(
            type(layer['id']) is str
            and re.fullmatch('[a-z][a-z0-9_]{0,63}', layer['id'])
            and layer['id'] not in ids,
            'duplicate or invalid id',
        )
        require(type(layer['role']) is str and layer['role'] in ROLES, 'role')
        require(integer(layer['z'], 0, 127) and layer['z'] not in zs, 'duplicate or invalid z')
        require(
            type(layer['provenance']) is str and layer['provenance'] in PROVENANCE, 'provenance'
        )
        p = layer['placement']
        require(
            isinstance(p, list)
            and len(p) == 4
            and all((integer(x) for x in p))
            and all((x > 0 for x in p[2:])),
            'placement',
        )
        x, y, w, h = p
        require(x + w <= m['canvas'][0] and y + h <= m['canvas'][1], 'placement outside canvas')
        name = asset(root, layer['asset'], [w, h], True, budget)
        require(name not in seen, 'duplicate asset/case alias')
        seen.add(name)
        ids.add(layer['id'])
        zs.add(layer['z'])
        roles.add(layer['role'])
    omitted = set()
    require(isinstance(m['omissions'], list), 'omissions')
    for o in m['omissions']:
        fields(o, 'role reason', 'omission')
        require(
            type(o['role']) is str
            and o['role'] in ROLES
            and o['role'] not in omitted
            and o['role'] not in roles,
            'omitted role represented or duplicate',
        )
        require(
            o['reason'] in ('intentionally_hidden', 'out_of_frame', 'not_segmented'),
            'omission reason',
        )
        omitted.add(o['role'])
    require(roles | omitted == ROLES, 'every canonical role must be accounted for')
    require(
        m['coverage'] == 'partial'
        or all((o['reason'] == 'intentionally_hidden' for o in m['omissions'])),
        'full coverage forbids missing/unsegmented roles',
    )
    require('face' in roles, 'face required')
    fields(m['backends'], 'iki cubism psd', 'backends')
    for name, status in m['backends'].items():
        fields(status, 'status blockers', 'backend')
        require(
            status['status'] in ('not_tested', 'blocked', 'declared_candidate'),
            'backend readiness cannot be certified here',
        )
        require(
            isinstance(status['blockers'], list)
            and all((type(x) is str and 0 < len(x) <= 160 for x in status['blockers']))
            and len(status['blockers']) <= 20,
            'backend blockers',
        )
        require(status['status'] != 'blocked' or bool(status['blockers']), 'blocked needs reason')
        require(
            status['status'] != 'declared_candidate'
            or not status['blockers'],
            'candidate cannot have blockers',
        )
    m['layers'].sort(key=lambda layer: layer['z'])
    m['omissions'].sort(key=lambda omission: omission['role'])
    for status in m['backends'].values():
        status['blockers'].sort()
    missing = sorted(IKI_MIN - roles)
    m['validation'] = {
        'full_decode': False,
        'runtime_ready': False,
        'total_asset_bytes': budget['bytes'],
        'backend_gates': {
            'iki': {
                'runtime_ready': False,
                'missing_roles': missing,
                'roles_eligible': not missing,
            },
            'cubism': {'runtime_ready': False},
            'psd': {'runtime_ready': False},
        },
    }
    return m

def stage_verified(manifest, root, target):
    """Trusted orchestrator only: new private staging directory of verified bytes.
    Failure leaves directory quarantined; caller must not hand it to a backend.
    """
    blobs: dict[str, bytes] = {}
    report = validate(manifest, root, capture=blobs)
    target = Path(target)
    target.mkdir(mode=448, exist_ok=False)

    def write(p, data):
        p.parent.mkdir(mode=448, parents=True, exist_ok=True)
        with p.open('xb') as f:
            f.write(data)
        p.chmod(256)
    for name, data in sorted(blobs.items()):
        write(target / name, data)
    normalized = {k: v for k, v in report.items() if k != 'validation'}
    write(target / 'manifest.json', canonical(normalized))
    write(target / 'validation.json', canonical(report['validation']))
    checked = validate(load(target / 'manifest.json'), target)
    require(checked == report, 'staging reread mismatch')
    return report

def canonical(m):
    return json.dumps(
        m, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False
    ).encode('utf-8') + b'\n'

def load(path):
    require(path.stat().st_size <= 256 * 1024, 'manifest too large')
    return json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=unique_json)

def main():
    p = argparse.ArgumentParser()
    p.add_argument('manifest', type=Path)
    args = p.parse_args()
    try:
        sys.stdout.buffer.write(canonical(validate(load(args.manifest), args.manifest.parent)))
    except (OSError, ValueError, TypeError, RecursionError):
        print('manifest rejected', file=sys.stderr)
        return 1
    return 0
if __name__ == '__main__':
    raise SystemExit(main())
