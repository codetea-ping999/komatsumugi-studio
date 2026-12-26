import copy
import hashlib
import json
import tempfile
import unittest
import struct
import zlib
from pathlib import Path
from core.avatar_layer_contract import (
    InvalidManifest, ROLES, canonical, load, stage_verified, unique_json, validate,
)

def png(w, h):

    def chunk(typ, b):
        return struct.pack('>I', len(b)) + typ + b + struct.pack('>I', zlib.crc32(typ + b))
    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress((b'\x00' + b'\x11"3\xff' * w) * h))
        + chunk(b'IEND', b'')
    )

def fixture(root):

    def asset(name, w, h):
        blob = png(w, h)
        (root / name).write_bytes(blob)
        return {'path': name, 'sha256': hashlib.sha256(blob).hexdigest()}
    layers = [
        {
            'id': 'face', 'role': 'face', 'z': 0, 'placement': [0, 0, 8, 8],
            'asset': asset('face.png', 8, 8), 'provenance': 'observed',
        },
        {
            'id': 'eye_left', 'role': 'eye_left', 'z': 1, 'placement': [2, 3, 2, 1],
            'asset': asset('eye_left.png', 2, 1), 'provenance': 'observed',
        },
    ]
    return {
        'version': 2, 'source': asset('source.png', 8, 8), 'canvas': [8, 8],
        'coverage': 'partial', 'layers': layers,
        'omissions': [
            {'role': r, 'reason': 'intentionally_hidden' if r == 'eye_right' else 'out_of_frame'}
            for r in sorted(ROLES - {'face', 'eye_left'})
        ],
        'backends': {
            'iki': {'status': 'not_tested', 'blockers': []},
            'cubism': {'status': 'blocked', 'blockers': ['editor not tested']},
            'psd': {'status': 'declared_candidate', 'blockers': []},
        },
    }

class ContractTests(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.m = fixture(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def reject(self, fn):
        m = copy.deepcopy(self.m)
        fn(m)
        with self.assertRaises((InvalidManifest, OSError)):
            validate(m, self.root)

    def test_good(self):
        self.assertEqual(validate(self.m, self.root)['coverage'], 'partial')

    def test_hash(self):
        self.reject(lambda m: m['source'].update(sha256='0' * 64))

    def test_canvas(self):
        self.reject(lambda m: m.update(canvas=[9, 8]))

    def test_duplicate_z(self):
        self.reject(lambda m: m['layers'][1].update(z=0))

    def test_duplicate_id(self):
        self.reject(lambda m: m['layers'][1].update(id='face'))

    def test_duplicate_path(self):
        self.reject(lambda m: m['layers'][0].update(asset=m['source']))

    def test_escape(self):
        self.reject(lambda m: m['source'].update(path='../source.png'))

    def test_windows_escape(self):
        self.reject(lambda m: m['source'].update(path='C:/source.png'))

    def test_invent_hidden(self):
        self.reject(lambda m: m['layers'][1].update(role='eye_right'))

    def test_full(self):
        self.reject(lambda m: m.update(coverage='full'))

    def test_claim_ready(self):
        self.reject(lambda m: m['backends']['iki'].update(status='ready'))

    def test_crop(self):
        self.reject(lambda m: m['layers'][1].update(placement=[1, 1, 3, 1]))

    def test_bounds(self):
        self.reject(lambda m: m['layers'][1].update(placement=[7, 7, 2, 1]))

    def test_missing_role(self):
        self.reject(lambda m: m['omissions'].pop())

    def test_bad_provenance(self):
        self.reject(lambda m: m['layers'][0].update(provenance='made_up'))

    def test_order(self):
        ref = canonical(validate(self.m, self.root))
        self.m['layers'].reverse()
        self.m['omissions'].reverse()
        self.assertEqual(ref, canonical(validate(self.m, self.root)))

    def test_dup_json(self):
        with self.assertRaises(InvalidManifest):
            json.loads('{"z":1,"z":2}', object_pairs_hook=unique_json)

    def test_boolean(self):
        self.reject(lambda m: m['layers'][0].update(z=False))

    def test_blockers(self):
        self.reject(lambda m: m['backends']['cubism'].update(blockers=[]))

    def test_symlink(self):
        try:
            (self.root / 'alias.png').symlink_to(self.root / 'source.png')
        except OSError:
            self.skipTest('symlink not available')
        self.reject(lambda m: m['source'].update(path='alias.png'))

    def test_old_candidate_rejected(self):
        self.reject(lambda m: m['backends']['iki'].update(status='candidate'))

    def test_hidden_iki_block(self):
        self.m['backends']['iki']['status'] = 'declared_candidate'
        gate = validate(self.m, self.root)['validation']
        self.assertFalse(gate['full_decode'])
        self.assertFalse(gate['runtime_ready'])
        self.assertFalse(gate['backend_gates']['iki']['runtime_ready'])
        self.assertIn('eye_right', gate['backend_gates']['iki']['missing_roles'])
        self.assertIn('mouth', gate['backend_gates']['iki']['missing_roles'])

    def test_forged_gate(self):
        self.reject(lambda m: m.update(validation={'runtime_ready': True}))

    def test_hardlink(self):
        import os
        alias = self.root / 'hard.png'
        try:
            os.link(self.root / 'source.png', alias)
        except OSError:
            self.skipTest('hardlink unavailable')
        self.reject(
            lambda m: m['layers'][0].update(asset={'path': 'hard.png',
                                                 'sha256': m['source']['sha256']})
        )

    def test_aggregate(self):
        import core.avatar_layer_contract as layer_contract
        from unittest.mock import patch
        cap = (self.root / 'source.png').stat().st_size + (self.root / 'face.png').stat().st_size
        with patch.object(layer_contract, 'BATCH_MAX', cap):
            with self.assertRaisesRegex(InvalidManifest, 'aggregate'):
                validate(self.m, self.root)

    def test_verified_stage(self):
        dest = self.root / 'stage'
        report = stage_verified(self.m, self.root, dest)
        (self.root / 'face.png').write_bytes(b'changed')
        self.assertEqual(report, validate(load(dest / 'manifest.json'), dest))
        with self.assertRaises((InvalidManifest, OSError)):
            validate(self.m, self.root)
        with self.assertRaises(FileExistsError):
            stage_verified(load(dest / 'manifest.json'), dest, dest)

    def test_no_stage_on_rejection(self):
        dest = self.root / 'rejected'
        self.m['source']['sha256'] = '0' * 64
        with self.assertRaises(InvalidManifest):
            stage_verified(self.m, self.root, dest)
        self.assertFalse(dest.exists())

    def test_root_alias(self):
        alias = self.root / 'root_link'
        try:
            alias.symlink_to(self.root, target_is_directory=True)
        except OSError:
            self.skipTest('symlink unavailable')
        with self.assertRaisesRegex(InvalidManifest, 'root symlink'):
            validate(self.m, alias)
if __name__ == '__main__':
    unittest.main()
