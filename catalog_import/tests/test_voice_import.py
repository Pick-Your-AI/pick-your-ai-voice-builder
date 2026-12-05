"""Tests for the voice-builder catalog import.

Source data is read from the pinned website commit. Set one of:

* ``PYA_WEBSITE_ROOT``: a pick-your-ai-website checkout that has the pinned commit, or
* ``PYA_VOICE_CATALOG`` and ``PYA_VOICE_ELECTRICITY``: paths to the two files.

``PYA_CONTRACT_V1`` (path to contracts/v1) plus jsonschema enables the schema test.
Run: ``python -m unittest discover -s catalog_import/tests -v``
"""
import copy
import importlib.util
import json
import os
import subprocess
import sys
import unittest
from decimal import Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import voice_import as vi  # noqa: E402

PIN = json.loads((HERE / 'source.json').read_text(encoding='utf-8'))


def load_source():
    root = os.environ.get('PYA_WEBSITE_ROOT')
    cat, ele = os.environ.get('PYA_VOICE_CATALOG'), os.environ.get('PYA_VOICE_ELECTRICITY')
    out = {}
    for key, path in (('catalog', cat), ('electricity', ele)):
        if path:
            raw = Path(path).read_bytes()
        elif root:
            raw = subprocess.run(['git', '-C', root, 'show', f'{PIN["commit"]}:{PIN["files"][key]["path"]}'],
                                 check=True, capture_output=True).stdout
        else:
            return None
        out[key] = json.loads(raw)
    return out['catalog'], out['electricity']


SOURCE = load_source()


def resolve(doc, pointer):
    cur = doc
    for part in pointer.split('/')[1:]:
        part = part.replace('~1', '/').replace('~0', '~')
        cur = cur[int(part)] if isinstance(cur, list) else cur[part]
    return cur


def walk_facts(obj):
    if isinstance(obj, dict):
        if 'metric_class' in obj and 'basis' in obj and 'value' in obj:
            yield obj
        for v in obj.values():
            yield from walk_facts(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from walk_facts(v)


@unittest.skipIf(SOURCE is None, 'set PYA_WEBSITE_ROOT or PYA_VOICE_CATALOG/PYA_VOICE_ELECTRICITY')
class ImportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog, cls.electricity = SOURCE
        cls.out = vi.build(copy.deepcopy(cls.catalog), copy.deepcopy(cls.electricity), PIN)
        cls.snap = cls.out['v1/catalog-snapshot.json']
        cls.book = cls.out['v1/pricebook.json']
        cls.vnext = cls.out['vnext/records.json']
        cls.elec = cls.out['vnext/electricity.json']
        cls.records = {r['id']: r for r in cls.vnext['records']}

    def build(self, mutate_catalog=None, mutate_electricity=None, pin=PIN):
        cat, ele = copy.deepcopy(self.catalog), copy.deepcopy(self.electricity)
        if mutate_catalog:
            mutate_catalog(cat)
        if mutate_electricity:
            mutate_electricity(ele)
        return vi.build(cat, ele, pin)

    # normal path -----------------------------------------------------------
    def test_committed_outputs_are_current_and_deterministic(self):
        again = vi.build(copy.deepcopy(self.catalog), copy.deepcopy(self.electricity), PIN)
        for rel, obj in self.out.items():
            self.assertEqual(vi.dumps(obj), vi.dumps(again[rel]), rel)
            self.assertEqual((HERE / 'out' / rel).read_text(encoding='utf-8'), vi.dumps(obj),
                             f'{rel} is stale; rerun voice_import.py')

    def test_every_source_element_is_accounted_for(self):
        rep = self.out['import-report.json']
        self.assertEqual(rep['source_counts'], PIN['expected_counts'])
        for row in rep['reconciliation']:
            produced = sum(v for k, v in row.items() if k != 'source' and isinstance(v, int))
            self.assertGreaterEqual(produced, 1, row)
        kinds = rep['vnext']['records_by_kind']
        self.assertEqual(kinds['model'], 20)
        self.assertEqual(kinds['system'], 12)
        self.assertEqual(kinds['inference_engine'], 5)
        self.assertEqual(len(self.elec['tariffs']), 95)
        self.assertEqual(len(self.elec['zones']), 88)
        prices = next(r for r in rep['reconciliation'] if r['section'] == 'hardware.price')
        self.assertEqual(prices['v1_rates'] + prices['vnext_rates'] + prices['unpriced'], 12)
        params = self.records['voice-builder.estimator.parameters']['spec']['parameters']
        keys = set()
        for p in params:
            keys.update(k for k in (p['key'], p['key'] + 'Note', p['key'] + 'Source') if k in self.catalog['assumptions'])
        self.assertEqual(keys, set(self.catalog['assumptions']))

    def test_source_paths_resolve_to_the_original_objects(self):
        docs = {PIN['files']['catalog']['path']: self.catalog, PIN['files']['electricity']['path']: self.electricity}
        refs = [i['extensions']['x_source'] for i in self.snap['items']]
        refs += [r['source'] for r in self.vnext['records']] + [t['source'] for t in self.elec['tariffs']]
        for ref in refs:
            self.assertEqual(ref['commit'], PIN['commit'])
            target = resolve(docs[ref['path']], ref['pointer'])
            if 'source_id' in ref and isinstance(target, dict) and 'id' in target:
                self.assertEqual(target['id'], ref['source_id'], ref)
        for z in self.elec['zones']:
            self.assertEqual(resolve(self.electricity, z['source_pointer']), [c['region_code'] for c in z['candidates']])

    def test_source_dates_are_preserved(self):
        for it in self.snap['items']:
            day = it['extensions']['x_source_checked']
            self.assertEqual(it['version'], day)
            self.assertEqual(it['updated_at'], day + 'T00:00:00Z')
            target = resolve(self.catalog, it['extensions']['x_source']['pointer'])
            if isinstance(target, dict) and 'checked' in target:
                self.assertEqual(target['checked'], day)
        for r in self.book['rates']:
            hw = next(h for h in self.catalog['hardware'] if r['valid_from'].startswith(h['price']['date'])
                      and h['price']['usd'] is not None and Decimal(str(h['price']['usd'])) == Decimal(r['unit_price']['amount']))
            self.assertEqual(hw['price']['scope'], 'gpu')

    # classification ---------------------------------------------------------
    def test_only_real_records_and_profiles_enter_v1(self):
        classes = {i['extensions']['x_record_class'] for i in self.snap['items']}
        self.assertLessEqual(classes, {'real_record', 'workload_profile'})
        v1_sources = {i['extensions']['x_source'].get('source_id') for i in self.snap['items']}
        self.assertNotIn('winlaptop16', v1_sources)
        self.assertEqual(self.records['voice-builder.system.winlaptop16']['record_class'], 'placeholder')
        self.assertTrue(all(r['record_class'] == 'placeholder' for r in self.vnext['records'] if r['kind'] == 'device_archetype'))

    def test_placeholder_assumptions_carry_no_borrowed_source(self):
        w = self.records['voice-builder.system.winlaptop16']['spec']
        for key in ('memory_gb', 'memory_bandwidth_gb_s', 'gpu_memory_share'):
            self.assertEqual(w[key]['basis'], 'assumed', key)
            self.assertNotIn('source_uri', w[key], key)

    def test_assumption_markers_are_never_reported_as_facts(self):
        docs = [self.snap, self.vnext]
        whole = partial = 0
        for f in (f for d in docs for f in walk_facts(d)):
            note = str(f.get('note', ''))
            if note.startswith('[assumption]'):
                whole += 1
                self.assertEqual(f['basis'], 'assumed', f)
                self.assertIn(f['metric_class'], ('assumption', 'product_setting'), f)
            elif '[assumption]' in note:
                partial += 1
                self.assertTrue(f['partial_assumption'].startswith('[assumption]'), f)
        self.assertGreater(whole, 40)
        self.assertGreaterEqual(partial, 5)

    def test_theoretical_peaks_stay_out_of_v1_spec(self):
        for it in (i for i in self.snap['items'] if i['kind'] == 'accelerator'):
            self.assertEqual(it['extensions']['x_memory_bandwidth_gb_s']['metric_class'], 'theoretical_peak')
            self.assertFalse({'memory_bandwidth_gb_s', 'tflops'} & set(it['spec']))
        server = next(i for i in self.snap['items'] if i['id'] == 'nvidia-rtx-pro-6000-blackwell-server')
        self.assertEqual(server['extensions']['x_peak_dense_fp16_tflops']['metric_class'], 'assumption')

    def test_engine_calibration_is_labelled_fit_or_assumption(self):
        cls = {r['source']['source_id']: r['spec']['decode_efficiency']['metric_class']
               for r in self.vnext['records'] if r['kind'] == 'inference_engine'}
        self.assertEqual(cls['lmstudio'], 'assumption')
        self.assertEqual(cls['llamacpp'], 'calibrated_fit')
        llama = next(r for r in self.vnext['records'] if r['id'] == 'voice-builder.engine.llamacpp')
        self.assertIn('batch size', llama['spec']['calibration']['partial_assumption'])

    def test_models_are_not_completed_with_invented_values(self):
        self.assertFalse([i for i in self.snap['items'] if i['kind'] == 'model'])
        self.assertNotIn('max_output_tokens', vi.dumps(self.snap))
        for r in (r for r in self.vnext['records'] if r['kind'] == 'model'):
            p = r['v1_projection']
            self.assertFalse(p['v1_ready'])
            self.assertEqual(set(p['missing_required']), {'max_output_tokens', 'modalities_in', 'modalities_out'})
            self.assertNotIn('max_output_tokens', p['spec'])
            self.assertEqual(len(r['spec']['artifacts']), len(resolve(self.catalog, r['source']['pointer'])['artifacts']))

    def test_measured_speedup_kept_separate_from_spec(self):
        q27 = self.records['voice-builder.model.qwen-qwen3-8-27b']['spec']
        self.assertNotIn('measured', q27['speculative']['value'])
        self.assertEqual(q27['speculative_measured'][0]['metric_class'], 'measured')

    # prices and money --------------------------------------------------------
    def test_electricity_amounts_are_exact(self):
        scales = {s['id'].split('.')[-1]: s for s in self.elec['sources']}
        for t in self.elec['tariffs']:
            src = scales[t['id'].split('.')[2]]
            expect = Decimal(str(t['source_value']['value'])) * Decimal(str(src['scale']))
            self.assertEqual(Decimal(t['unit_price']['amount']), expect, t['id'])
            self.assertEqual(t['unit_price']['currency'], src['currency'])
        us = next(t for t in self.elec['tariffs'] if t['id'] == 'voice-builder.electricity.eia.us')
        self.assertEqual(us['unit_price']['amount'], '0.1817')
        gb = [t for t in self.elec['tariffs'] if t['region_code'] == 'GB']
        self.assertEqual(len(gb), 2)
        self.assertEqual({t['period']['start'] for t in gb}, {'2026-10-01', '2027-01-01'})

    def test_null_price_becomes_explicit_unknown(self):
        def drop(cat):
            cat['hardware'][0]['price']['usd'] = None
        out = self.build(drop)
        self.assertEqual(len(out['v1/pricebook.json']['rates']), len(self.book['rates']) - 1)
        unknown = [u for u in out['vnext/records.json']['unpriced'] if u['record_id'] == 'nvidia-geforce-rtx-5090']
        self.assertEqual(unknown[0]['state'], 'unknown')

    def test_decimal_helper(self):
        self.assertEqual(vi.dec(1999), '1999')
        self.assertEqual(vi.dec(Decimal('0.10')), '0.1')
        self.assertEqual(vi.dec(Decimal('26.32') * Decimal('0.01')), '0.2632')
        with self.assertRaises(vi.ImportErrorDrift):
            vi.dec(-1)
        with self.assertRaises(vi.ImportErrorDrift):
            vi.date_ts('2026-12')

    # drift ------------------------------------------------------------------
    def test_count_drift_is_detected(self):
        with self.assertRaisesRegex(vi.ImportErrorDrift, 'catalog.models'):
            self.build(lambda c: c['models'].pop())
        with self.assertRaisesRegex(vi.ImportErrorDrift, 'electricity.zones'):
            self.build(mutate_electricity=lambda e: e['zones'].pop('Europe/Paris'))

    def test_new_section_or_field_is_detected(self):
        with self.assertRaisesRegex(vi.ImportErrorDrift, 'sections'):
            self.build(lambda c: c.__setitem__('gpus', []))
        with self.assertRaisesRegex(vi.ImportErrorDrift, 'memoryType'):
            self.build(lambda c: c['hardware'][3].__setitem__('memoryType', 'GDDR7'))

    def test_changed_statistic_period_is_detected(self):
        def shift(e):
            e['sources'][0]['period'] = 'October 2026'
        with self.assertRaisesRegex(vi.ImportErrorDrift, 'period'):
            self.build(mutate_electricity=shift)

    def test_unpinned_input_is_rejected(self):
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            cat, ele = Path(d, 'c.json'), Path(d, 'e.json')
            cat.write_text(json.dumps(self.catalog), encoding='utf-8')
            ele.write_text(json.dumps(self.electricity), encoding='utf-8')
            self.assertEqual(vi.main(['--catalog', str(cat), '--electricity', str(ele), '--out', d, '--check']), 2)


CONTRACT = os.environ.get('PYA_CONTRACT_V1')


@unittest.skipUnless(SOURCE is not None and CONTRACT and importlib.util.find_spec('jsonschema'),
                     'needs source data, PYA_CONTRACT_V1 and jsonschema')
class ContractTest(unittest.TestCase):
    def test_outputs_validate_against_real_v1(self):
        spec = importlib.util.spec_from_file_location('validate_v1', HERE / 'validate_v1.py')
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertEqual(mod.main(['--contract', CONTRACT, '--out', str(HERE / 'out')]), 0)


if __name__ == '__main__':
    unittest.main()
