#!/usr/bin/env python3
"""Validate the import outputs against a real contracts/v1 checkout.

    python validate_v1.py --contract <pick-your-ai-research>/contracts/v1 [--research <research root>]

Needs ``jsonschema>=4.20`` (the research repo's test dependency). Checks:

1. CatalogSnapshot, Pricebook and every CatalogItem against the v1 JSON Schemas
   (same Draft 2020-12 validator and registry as reference/validate_payload.py).
2. Strict RFC 3339 date-times and https URIs (jsonschema skips ``format`` unless
   optional packages are installed).
3. Every Pricebook rate resolves to an item id+version in the snapshot.
4. Only real records and workload profiles enter v1 (no placeholders, UI
   vocabulary or estimator parameters).
5. Each vNext ``v1_projection`` fails v1 *only* on its declared missing fields.
6. A deliberately broken item is rejected (the validator is live).
7. With --research: crosswalked earlier versions agree on shared spec fields.
"""
from __future__ import annotations

import argparse
import copy
import json
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
RFC3339 = re.compile(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$')
TS_KEYS = {'checked_at', 'updated_at', 'captured_at', 'valid_from', 'valid_until'}
V1_CLASSES = {'real_record', 'workload_profile'}


def walk(obj, path=''):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield from walk(v, f'{path}/{k}')
            yield path, k, v
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from walk(v, f'{path}/{i}')


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--contract', required=True, type=Path, help='path to contracts/v1')
    ap.add_argument('--out', type=Path, default=HERE / 'out')
    ap.add_argument('--research', help='pick-your-ai-research checkout for the crosswalk comparison')
    args = ap.parse_args(argv)
    try:
        from jsonschema import Draft202012Validator, FormatChecker
        from referencing import Registry, Resource
    except ImportError:
        print('jsonschema>=4.20 and referencing are required', file=sys.stderr)
        return 3

    schemas = {p.name: json.loads(p.read_text(encoding='utf-8')) for p in (args.contract / 'schemas').glob('*.schema.json')}
    registry = Registry().with_resources((s['$id'], Resource.from_contents(s)) for s in schemas.values())

    def validator(schema):
        Draft202012Validator.check_schema(schema)
        return Draft202012Validator(schema, registry=registry, format_checker=FormatChecker())

    def errors(name, payload):
        return sorted(validator(schemas[name]).iter_errors(payload), key=lambda e: list(map(str, e.absolute_path)))

    snap = json.loads((args.out / 'v1/catalog-snapshot.json').read_text(encoding='utf-8'))
    book = json.loads((args.out / 'v1/pricebook.json').read_text(encoding='utf-8'))
    vnext = json.loads((args.out / 'vnext/records.json').read_text(encoding='utf-8'))
    failures, passed = [], []

    def check(label, errs):
        if errs:
            failures.extend(f'{label}: {e}' for e in errs)
        else:
            passed.append(label)

    check('schema catalog-snapshot', [f'/{"/".join(map(str, e.absolute_path))}: {e.message}' for e in errors('catalog-snapshot.schema.json', snap)])
    check('schema pricebook', [f'/{"/".join(map(str, e.absolute_path))}: {e.message}' for e in errors('pricebook.schema.json', book)])
    item_errs = []
    for it in snap['items']:
        item_errs += [f'{it["id"]}: /{"/".join(map(str, e.absolute_path))}: {e.message}' for e in errors('catalog-item.schema.json', it)]
    check(f'schema catalog-item x{len(snap["items"])}', item_errs)

    fmt = []
    for doc_name, doc in (('snapshot', snap), ('pricebook', book)):
        for path, key, value in walk(doc):
            if key in TS_KEYS and not (isinstance(value, str) and RFC3339.match(value)):
                fmt.append(f'{doc_name}{path}/{key}: not RFC 3339: {value!r}')
            if key == 'source_uri' and not (isinstance(value, str) and re.match(r'^https://[^\s/]+/\S*$', value)):
                fmt.append(f'{doc_name}{path}/{key}: not an https URI: {value!r}')
    check('strict date-time and URI formats', fmt)

    keys = {(i['id'], i['version']) for i in snap['items']}
    check('pricebook references resolve', [f'{r["id"]} -> {r["catalog_item_id"]}@{r["catalog_item_version"]}'
                                           for r in book['rates'] if (r['catalog_item_id'], r['catalog_item_version']) not in keys])

    vids = {r['id'] for r in vnext['records']}
    check('record classes admitted to v1', [f'{i["id"]}: {i["extensions"].get("x_record_class")}' for i in snap['items']
                                            if i['extensions'].get('x_record_class') not in V1_CLASSES or i['id'] in vids])

    proj = []
    item_schema = schemas['catalog-item.schema.json']
    n_proj = 0
    for r in vnext['records']:
        p = r.get('v1_projection')
        if not p:
            continue
        n_proj += 1
        sub = dict(item_schema['$defs'][f'spec_{p["kind"]}'])
        errs = list(validator(sub).iter_errors(p['spec']))
        missing = sorted(re.match(r"'([^']+)' is a required property", e.message).group(1)
                         for e in errs if e.validator == 'required')
        other = [e.message for e in errs if e.validator != 'required']
        if other or missing != sorted(p['missing_required']) or p['v1_ready'] != (not missing):
            proj.append(f'{r["id"]}: declared missing {p["missing_required"]}, schema says missing {missing}, other {other}')
    check(f'vNext v1_projection gaps are exactly the declared fields x{n_proj}', proj)

    broken = copy.deepcopy(next(i for i in snap['items'] if i['kind'] == 'accelerator'))
    broken['spec'].pop('vram_gb')
    check('negative control (accelerator without vram_gb is rejected)',
          [] if errors('catalog-item.schema.json', broken) else ['broken item was accepted'])

    notes = []
    if args.research:
        for it in snap['items']:
            for x in it['extensions'].get('x_crosswalk', []):
                if x['relation'] != 'same_entity_earlier_version' or 'pick-your-ai-research@' not in x['target']:
                    continue
                sha, path = x['target'].split('@', 1)[1].split(':', 1)
                old = json.loads(subprocess.run(['git', '-C', args.research, 'show', f'{sha}:{path}'],
                                                check=True, capture_output=True).stdout)
                if old['id'] != it['id'] or old['kind'] != it['kind'] or old['version'] != x['target_version']:
                    failures.append(f'crosswalk {it["id"]}: target identity mismatch')
                    continue
                for k in sorted(set(old['spec']) & set(it['spec'])):
                    if old['spec'][k] != it['spec'][k]:
                        if isinstance(old['spec'][k], list) and set(it['spec'][k]) <= set(old['spec'][k]):
                            notes.append(f'{it["id"]}.{k}: voice subset {it["spec"][k]} of research {old["spec"][k]}')
                        else:
                            failures.append(f'crosswalk {it["id"]}.{k}: voice {it["spec"][k]!r} != research {old["spec"][k]!r}')
        passed.append('crosswalk comparison against research proposals')

    for p in passed:
        print('PASS', p)
    for n in notes:
        print('NOTE', n)
    for f in failures:
        print('FAIL', f)
    print(f'{len(passed)} passed, {len(failures)} failed')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
