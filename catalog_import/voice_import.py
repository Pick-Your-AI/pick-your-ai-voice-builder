#!/usr/bin/env python3
"""Convert the voice-builder demo catalog into contract v1 records plus a vNext sidecar.

Inputs are the two demo files pinned in source.json (website PR #365):
``demo/voice-builder/catalog.json`` and ``demo/voice-builder/electricity.json``.

Outputs (deterministic, no wall-clock values):

* ``out/v1/catalog-snapshot.json``: a contract v1.0.0 CatalogSnapshot holding only
  records whose v1 required fields are all present in the source.
* ``out/v1/pricebook.json``: a contract v1.0.0 Pricebook with the prices that
  belong to those v1 records.
* ``out/vnext/records.json``: every other source record as a proposed
  next-version record, with the partial v1 projection and the missing v1 fields.
* ``out/vnext/electricity.json``: electricity statistics, tariffs and the time
  zone map (v1 has no energy meter).
* ``out/import-report.json``: per-section counts, reconciliation and drift check.

Standard library only. Run ``python3 voice_import.py --help``.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from decimal import Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent
PIN_FILE = HERE / 'source.json'
VNEXT_VERSION = 'voice-import-vnext-0.1'
V1 = '1.0.0'


class ImportErrorDrift(Exception):
    """Raised when the source no longer matches the pinned shape or counts."""


# --------------------------------------------------------------------------- helpers

def date_ts(day: str) -> str:
    """v1 timestamps are RFC 3339 date-times; the source records dates only.

    The time component is a fixed 00:00:00Z convention, not an observation time.
    The original date is always kept beside it (``x_source_checked`` / ``checked``).
    """
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day or ''):
        raise ImportErrorDrift(f'expected YYYY-MM-DD date, got {day!r}')
    return day + 'T00:00:00Z'


def dec(value) -> str:
    """Non-negative decimal string as v1 money expects, without float artefacts."""
    d = Decimal(str(value))
    if d < 0:
        raise ImportErrorDrift(f'negative amount {value!r}')
    text = format(d.normalize(), 'f')
    if '.' in text:
        text = text.rstrip('0').rstrip('.')
    return text or '0'


def slug(text: str) -> str:
    return re.sub(r'[^a-z0-9]+', '-', text.lower()).strip('-')


def marker(note) -> str | None:
    """Return the demo's evidence marker when it qualifies the whole value.

    A note that *starts* with ``[assumption]`` / ``[inferred]`` marks the value itself.
    A marker later in the note qualifies only part of it (see ``caveat``).
    """
    if not isinstance(note, str):
        return None
    if note.startswith('[assumption]'):
        return 'assumed'
    if note.startswith('[inferred]'):
        return 'inferred'
    return None


def caveat(note):
    """Text after a mid-note ``[assumption]`` marker: a partial assumption, kept explicit."""
    if isinstance(note, str) and '[assumption]' in note and not note.startswith('[assumption]'):
        return '[assumption]' + note.split('[assumption]', 1)[1]
    return None


def fact(value, *, metric_class, basis='published', unit=None, source=None, checked=None,
         note=None, pointer=None, extra=None):
    """One sourced value. Shape follows hardware PR #2 facts plus ``metric_class``.

    basis: published | inferred | assumed | unknown (what the cited source says).
    metric_class: spec | theoretical_peak | observed | measured | calibrated_fit |
    assumption | product_setting (what kind of number it is).
    """
    m = marker(note)
    if m:
        basis = m
        if m == 'assumed' and metric_class not in ('product_setting',):
            metric_class = 'assumption'
    if value is None and basis != 'assumed':
        basis = 'unknown'
    out = {'value': value}
    if unit:
        out['unit'] = unit
    out['metric_class'] = metric_class
    out['basis'] = basis
    if source:
        out['source_uri'] = source
    if checked:
        out['checked'] = checked
    if note:
        out['note'] = note
        partial = caveat(note)
        if partial:
            out['partial_assumption'] = partial
    if pointer:
        out['source_pointer'] = pointer
    if extra:
        out.update(extra)
    return out


def lift(obj, *, metric_class, pointer, default_checked=None, value_keys=None):
    """Turn a demo sub-object with source/checked/note keys into a fact."""
    if obj is None:
        return fact(None, metric_class=metric_class, pointer=pointer,
                    note='null in source')
    meta = {'source', 'checked', 'note'}
    value = {k: v for k, v in obj.items() if k not in meta}
    if value_keys is not None:
        value = {k: value[k] for k in value_keys if k in value}
    return fact(value, metric_class=metric_class, source=obj.get('source'),
                checked=obj.get('checked', default_checked), note=obj.get('note'),
                pointer=pointer)


def require_keys(section, obj, handled, pointer):
    unknown = sorted(set(obj) - set(handled))
    if unknown:
        raise ImportErrorDrift(f'{pointer}: unmapped field(s) {unknown} in {section}; '
                               'extend the mapping before importing')


class Ctx:
    def __init__(self, pin):
        self.pin = pin
        self.sha = pin['commit']
        self.commit_time = pin['commit_time']
        self.cat_path = pin['files']['catalog']['path']
        self.ele_path = pin['files']['electricity']['path']

    def blob_url(self, path):
        return f"https://github.com/{self.pin['repository']}/blob/{self.sha}/{path}"

    def src(self, path, pointer, source_id=None):
        out = {'repository': self.pin['repository'], 'pull_request': self.pin['pull_request'],
               'commit': self.sha, 'path': path, 'pointer': pointer}
        if source_id is not None:
            out['source_id'] = source_id
        return out

    def import_prov(self, path, pointer):
        return {'source_uri': self.blob_url(path), 'checked_at': self.commit_time,
                'verification_status': 'unverified',
                'notes': f'Imported from {path}#{pointer} at website commit {self.sha} '
                         f'(PR #{self.pin["pull_request"]}); checked_at is that commit time.'}


def vendor_prov(urls_with_notes, checked_day):
    """Provenance entries for the vendor sources a record cites (deduplicated, ordered)."""
    seen, out = {}, []
    for url, note, day in urls_with_notes:
        if not url:
            continue
        day = day or checked_day
        key = url
        if key in seen:
            entry = seen[key]
            if note and note not in entry['notes']:
                entry['notes'] += '; ' + note
            continue
        entry = {'source_uri': url, 'checked_at': date_ts(day), 'verification_status': 'unverified',
                 'notes': f'Cited by the voice-builder catalog (checked {day})' + (f': {note}' if note else '')}
        seen[key] = entry
        out.append(entry)
    return out


def v1_item(ctx, *, id, kind, tier, name, version, spec, provenance, description, extensions,
            license=None, tags=None):
    item = {'schema_version': V1, 'id': id, 'kind': kind, 'tier': tier, 'name': name[:180],
            'version': version, 'status': 'active', 'billing_class': 'unknown', 'spec': spec,
            'description': description}
    if tags:
        item['tags'] = tags
    item['provenance'] = provenance
    if license:
        item['license'] = license
    item['updated_at'] = date_ts(version)
    item['extensions'] = extensions
    return item


def vnext(ctx, *, id, kind, record_class, name, version, source, provenance, spec,
          presentation=None, v1_projection=None, crosswalk=None, proposals=None, notes=None):
    rec = {'schema_version': VNEXT_VERSION, 'contract_status': 'proposed', 'id': id, 'kind': kind,
           'record_class': record_class, 'name': name, 'version': version, 'source': source,
           'provenance': provenance, 'spec': spec}
    if v1_projection is not None:
        rec['v1_projection'] = v1_projection
    if crosswalk:
        rec['crosswalk'] = crosswalk
    if presentation:
        rec['presentation'] = presentation
    if proposals:
        rec['proposals'] = proposals
    if notes:
        rec['notes'] = notes
    return rec


def projection(kind, spec, required):
    missing = [f for f in required if f not in spec]
    return {'kind': kind, 'spec': spec, 'missing_required': missing,
            'v1_ready': not missing}


# v1 required spec fields per kind used here (contracts/v1 generate_schemas.py).
V1_REQUIRED = {
    'model': ['provider_ref', 'model_type', 'modalities_in', 'modalities_out', 'context_window_tokens',
              'max_output_tokens', 'access_modes', 'model_formats'],
    'inference_engine': ['backends', 'model_formats', 'supported_precisions'],
    'accelerator': ['accelerator_type', 'vendor', 'model_name', 'vram_gb', 'backends', 'precisions'],
    'workload': ['workload_type', 'modalities'],
    'context_policy': [],
    'model_provider': [],
}

BACKEND_V1 = {'CUDA': 'cuda', 'ROCm': 'rocm', 'Metal': 'metal', 'CPU': 'cpu', 'Vulkan': 'other'}
FORMAT_V1 = {'gguf': 'gguf', 'safetensors': 'safetensors', 'mlx': 'other'}
PRECISION_V1 = {'BF16': 'bf16', 'bf16': 'bf16', 'F16': 'fp16', 'FP8': 'fp8'}
SPDX = {'Apache-2.0', 'MIT'}

# --------------------------------------------------------------------------- crosswalks
# Hand-reviewed identity links to existing public proposals. Nothing here is inferred
# from names at run time; changing a row is a reviewed mapping change.
RESEARCH = 'Pick-Your-AI/pick-your-ai-research@01608126652bd67bafd61763039a2e2d9ffaf8e1'
HARDWARE_PR2 = 'Pick-Your-AI/pick-your-ai-hardware#2@27969803ab491435f59d1fb87a26ff5d9edea21d'

# GPU card behind each dedicated-memory hardware entry: v1 accelerator identity.
ACCELERATORS = {
    'desktop5090': {'id': 'nvidia-geforce-rtx-5090', 'model_name': 'GeForce RTX 5090',
                    'crosswalk': [
                        {'target': f'{RESEARCH}:catalog/proposals/t2-compute-nvidia-geforce-rtx-5090-2026-10-18.json',
                         'target_id': 'nvidia-geforce-rtx-5090', 'target_version': '2026-10-18',
                         'relation': 'same_entity_earlier_version'},
                        {'target': f'{HARDWARE_PR2}:catalog/proposed/gpu/nvidia-rtx-5090-fe.json',
                         'target_id': 'nvidia-rtx-5090-fe', 'relation': 'board_variant_of'}]},
    'desktop4090': {'id': 'nvidia-geforce-rtx-4090', 'model_name': 'GeForce RTX 4090',
                    'crosswalk': [
                        {'target': f'{RESEARCH}:catalog/proposals/t2-compute-nvidia-geforce-rtx-4090-2026-10-18.json',
                         'target_id': 'nvidia-geforce-rtx-4090', 'target_version': '2026-10-18',
                         'relation': 'same_entity_earlier_version'}]},
    'desktop5080': {'id': 'nvidia-geforce-rtx-5080', 'model_name': 'GeForce RTX 5080',
                    'crosswalk': [
                        {'target': f'{RESEARCH}:catalog/proposals/t2-compute-nvidia-geforce-rtx-5080-2026-10-18.json',
                         'target_id': 'nvidia-geforce-rtx-5080', 'target_version': '2026-10-18',
                         'relation': 'same_entity_earlier_version'}]},
    'pro6000': {'id': 'nvidia-rtx-pro-6000-blackwell-workstation',
                'model_name': 'RTX PRO 6000 Blackwell Workstation Edition',
                'crosswalk': [
                    {'target': f'{RESEARCH}:catalog/proposals/t2-compute-nvidia-rtx-pro-6000-blackwell-workstation-2026-10-18.json',
                     'target_id': 'nvidia-rtx-pro-6000-blackwell-workstation', 'target_version': '2026-10-18',
                     'relation': 'same_entity_earlier_version'},
                    {'target': f'{HARDWARE_PR2}:catalog/proposed/gpu/nvidia-rtx-pro-6000-blackwell-workstation.json',
                     'target_id': 'nvidia-rtx-pro-6000-blackwell-workstation', 'relation': 'same_entity'}]},
    'rtxproserver': {'id': 'nvidia-rtx-pro-6000-blackwell-server',
                     'model_name': 'RTX PRO 6000 Blackwell Server Edition',
                     'crosswalk': [
                         {'target': f'{HARDWARE_PR2}:catalog/proposed/gpu/nvidia-rtx-pro-6000-blackwell-server.json',
                          'target_id': 'nvidia-rtx-pro-6000-blackwell-server', 'relation': 'same_entity'}]},
}

# Whole-machine records. record_class separates specific products from classes and
# placeholders so that only specific, sourced things become product facts.
SYSTEMS = {
    'desktop5090': ('reference_class', 'Desktop PC with one GPU card; CPU is a demo default, host board from the AM5 reference builds', []),
    'desktop4090': ('reference_class', 'Desktop PC with one GPU card; CPU is a demo default, host board from the AM5 reference builds', []),
    'desktop5080': ('reference_class', 'Desktop PC with one GPU card; CPU is a demo default, host board from the AM5 reference builds', []),
    'pro6000': ('reference_class', 'Workstation with RTX PRO 6000 cards; CPU is a demo default, host board from the WRX90 reference build', []),
    'rtxproserver': ('reference_class', 'NVIDIA RTX PRO Server reference platform; partners choose CPUs, board and price', []),
    'm5max': ('real_record', 'Specific Apple store configuration', []),
    'studiom5u': ('real_record', 'Specific Apple store configuration', [
        {'target': f'{HARDWARE_PR2}:catalog/proposed/system/apple-mac-studio-m5ultra-36c-80g.json',
         'target_id': 'apple-mac-studio-m5ultra-36c-80g', 'relation': 'same_chip_configuration_candidate'}]),
    'minim5pro': ('real_record', 'Specific Apple store configuration', [
        {'target': f'{HARDWARE_PR2}:catalog/proposed/system/apple-mac-mini-m5pro-15c-16g.json',
         'target_id': 'apple-mac-mini-m5pro-15c-16g', 'relation': 'same_chip_configuration_candidate'}]),
    'mbair5': ('real_record', 'Specific Apple store configuration', []),
    'dgxspark': ('real_record', 'Specific NVIDIA Marketplace configuration', [
        {'target': f'{HARDWARE_PR2}:catalog/proposed/system/nvidia-dgx-spark.json',
         'target_id': 'nvidia-dgx-spark', 'relation': 'same_entity'}]),
    'strixhalo': ('reference_class', 'Class of mini PCs built around one AMD chip; chip facts are AMD\'s, the system is not one product', [
        {'target': f'{HARDWARE_PR2}:catalog/proposed/cpu/amd-ryzen-ai-max-395.json',
         'target_id': 'amd-ryzen-ai-max-395', 'relation': 'uses_chip'},
        {'target': f'{HARDWARE_PR2}:catalog/proposed/build/b09-strix-halo-128.json',
         'target_id': 'b09-strix-halo-128', 'relation': 'example_build'}]),
    'winlaptop16': ('placeholder', 'Anonymized everyday Windows laptop; memory, bandwidth and GPU share are assumptions', []),
}

# Model publishers: the Hugging Face organisation that owns each model repository.
PROVIDERS = {
    'Qwen': {'id': 'cat.model_provider.qwen', 'crosswalk': [
        {'target': f'{RESEARCH}:catalog/proposals/t1-provider-qwen.json', 'target_id': 'cat.model_provider.qwen',
         'target_version': '2026-10-16', 'relation': 'same_entity_earlier_version'}]},
    'openai': {'id': 'voice-builder.model_provider.openai-hf', 'crosswalk': [
        {'target': f'{RESEARCH}:catalog/proposals/t1-provider-openai.json', 'target_id': 'cat.model_provider.openai',
         'relation': 'same_organisation_different_offering', 'note': 'research record is the OpenAI API provider; this is the open-weight publisher on Hugging Face'}]},
    'google': {'id': 'voice-builder.model_provider.google-hf', 'crosswalk': [
        {'target': f'{RESEARCH}:catalog/proposals/t1-provider-google.json', 'target_id': 'cat.model_provider.google',
         'relation': 'same_organisation_different_offering', 'note': 'research record is the Gemini API; this is the Gemma publisher on Hugging Face'}]},
    'meta-llama': {'id': 'voice-builder.model_provider.meta-llama-hf'},
    'mistralai': {'id': 'voice-builder.model_provider.mistralai-hf'},
    'microsoft': {'id': 'voice-builder.model_provider.microsoft-hf'},
    'deepseek-ai': {'id': 'voice-builder.model_provider.deepseek-ai-hf'},
}

ENGINE_CROSSWALK = {
    'llamacpp': [{'target': f'{RESEARCH}:catalog/proposals/t2-engine-llama-cpp-v0.7.0.json',
                  'target_id': 'inference-llama-cpp', 'target_version': 'v0.7.0',
                  'relation': 'same_software_release_pinned_elsewhere'}],
    'vllm': [{'target': f'{RESEARCH}:catalog/proposals/t2-engine-vllm-v0.31.0.json',
              'target_id': 'inference-vllm', 'target_version': 'v0.31.0',
              'relation': 'same_software_release_pinned_elsewhere'}],
}

WORKLOAD_TYPE = {'chat': 'chat', 'completion': 'completion', 'agent': 'agentic', 'rag': 'rag', 'batch': 'batch'}

# Statistical period of each electricity publication, checked against the source text.
ELECTRICITY_PERIODS = {
    'eia': ('September 2026', '2026-09-01', '2026-09-30', 'official_statistic_average_revenue'),
    'eurostat': ('first half of 2026 (2026-S1)', '2026-01-01', '2026-06-30', 'official_statistic_consumption_band'),
    'ofgem': (None, None, None, 'regulated_unit_rate_cap'),
}

CATALOG_SECTIONS = ['about', 'families', 'needs', 'devices', 'models', 'hardware', 'hosts', 'ram',
                    'contexts', 'engines', 'usageProfiles', 'assumptions']
ELECTRICITY_SECTIONS = ['about', 'checked', 'default', 'sources', 'zones']


# --------------------------------------------------------------------------- counts

def count(catalog, electricity):
    return {
        'catalog.families': len(catalog['families']),
        'catalog.needs': len(catalog['needs']),
        'catalog.devices': len(catalog['devices']),
        'catalog.models': len(catalog['models']),
        'catalog.models.artifacts': sum(len(m['artifacts']) for m in catalog['models']),
        'catalog.hardware': len(catalog['hardware']),
        'catalog.hosts': len(catalog['hosts']),
        'catalog.ram': len(catalog['ram']),
        'catalog.contexts': len(catalog['contexts']),
        'catalog.engines': len(catalog['engines']),
        'catalog.usageProfiles': len(catalog['usageProfiles']),
        'catalog.assumptions.keys': len(catalog['assumptions']),
        'electricity.sources': len(electricity['sources']),
        'electricity.sources.entries': sum(len(s['entries']) for s in electricity['sources']),
        'electricity.zones': len(electricity['zones']),
    }


def check_shape(catalog, electricity, pin):
    if list(catalog) != CATALOG_SECTIONS:
        raise ImportErrorDrift(f'catalog sections changed: {list(catalog)} != {CATALOG_SECTIONS}')
    if list(electricity) != ELECTRICITY_SECTIONS:
        raise ImportErrorDrift(f'electricity sections changed: {list(electricity)}')
    actual = count(catalog, electricity)
    expected = pin['expected_counts']
    drift = {k: {'expected': expected.get(k), 'actual': v} for k, v in actual.items() if expected.get(k) != v}
    if drift:
        raise ImportErrorDrift('count drift against source.json: ' + json.dumps(drift, sort_keys=True))
    return actual


# --------------------------------------------------------------------------- sections

def hardware_records(ctx, catalog):
    handled = {'id', 'speedClass', 'label', 'short', 'spoken', 'word', 'describe', 'sub', 'icon', 'drawing',
               'memory', 'vramGb', 'unifiedGb', 'unifiedGbNote', 'ramConfigurable', 'gpuBandwidthGBs',
               'gpuBandwidthNote', 'gpuShare', 'gpuShareNote', 'gpusPerMachine', 'backends', 'backend', 'cpu',
               'bandwidth', 'bandwidthSpoken', 'pros', 'cons', 'sources', 'tflopsFp16', 'tflopsFp16Note',
               'tflopsFp16Source', 'power', 'price', 'scaleOut', 'host', 'gpuLink', 'checked'}
    v1_items, systems, rates, system_rates, unpriced = [], [], [], [], []
    for i, h in enumerate(catalog['hardware']):
        ptr = f'/hardware/{i}'
        require_keys('hardware', h, handled, ptr)
        day = h['checked']
        version = day
        power, price = h['power'], h['price']
        rclass, rnote, xwalk = SYSTEMS[h['id']]
        # a placeholder's generic sources (e.g. a backend build doc) never back its assumed figures
        src0 = h['sources'][0] if (h['sources'] and rclass != 'placeholder') else None
        bw = fact(h['gpuBandwidthGBs'], unit='GB/s', metric_class='theoretical_peak',
                  source=src0, checked=day,
                  note=h.get('gpuBandwidthNote') or 'vendor-stated peak memory bandwidth (per GPU where the machine has several)',
                  pointer=f'{ptr}/gpuBandwidthGBs')
        tflops = fact(h['tflopsFp16'], unit='TFLOPS', metric_class='theoretical_peak',
                      source=h.get('tflopsFp16Source'), checked=day, note=h['tflopsFp16Note'],
                      pointer=f'{ptr}/tflopsFp16')
        link = None
        if 'gpuLink' in h:
            gl = h['gpuLink']
            link = fact({'gen': gl['gen'], 'lanes': gl['lanes']}, metric_class='spec', source=gl['source'],
                        checked=gl.get('checked'), note=gl.get('note'), pointer=f'{ptr}/gpuLink')
            if '[inferred]' in (gl.get('note') or ''):
                link['basis'] = 'inferred'
        acc_ref = None
        if h['id'] in ACCELERATORS:
            a = ACCELERATORS[h['id']]
            if h['memory'] != 'dedicated' or 'FP16/BF16' not in (h['tflopsFp16Note'] or ''):
                raise ImportErrorDrift(f'{ptr}: accelerator mapping premise no longer holds')
            spec = {'accelerator_type': 'gpu', 'vendor': 'NVIDIA', 'model_name': a['model_name'],
                    'vram_gb': h['vramGb'], 'backends': [BACKEND_V1[b] for b in h['backends']],
                    'precisions': ['bf16', 'fp16']}
            if power['scope'] == 'gpu' and power['watts'] is not None:
                spec['rated_power_w'] = power['watts']
            if link:
                spec['interconnect'] = 'pcie'
            prov = [ctx.import_prov(ctx.cat_path, ptr)] + vendor_prov(
                [(u, None, None) for u in h['sources']] +
                [(h.get('tflopsFp16Source'), 'FP16/BF16 tensor rate (precisions)', None),
                 (power.get('source'), 'rated power', None),
                 (link and link['source_uri'], 'PCIe link', link and link.get('checked'))], day)
            ext = {'x_source': ctx.src(ctx.cat_path, ptr, h['id']), 'x_record_class': 'real_record',
                   'x_source_checked': day,
                   'x_memory_bandwidth_gb_s': bw, 'x_peak_dense_fp16_tflops': tflops,
                   'x_derived_fields': {'spec.precisions': 'bf16/fp16 from the cited FP16/BF16 tensor-rate source; other precisions not stated in the voice-builder catalog',
                                        'spec.backends': 'catalog backends list mapped to v1 enum'},
                   'x_crosswalk': a['crosswalk'], 'x_proposals': ['P4']}
            if link:
                ext['x_pcie_link'] = link
            item = v1_item(ctx, id=a['id'], kind='accelerator', tier='T2',
                           name=f'NVIDIA {a["model_name"]}', version=version, spec=spec, provenance=prov,
                           description='GPU card facts from the voice-builder catalog (website PR #365). Advertised memory, '
                                       'peak bandwidth and peak tensor rate are vendor ratings, not measured fit or speed.',
                           extensions=ext)
            v1_items.append(item)
            acc_ref = {'id': a['id'], 'version': version}
            if price['scope'] == 'gpu' and price['usd'] is not None:
                rates.append({
                    'id': f'voice-builder.price.{a["id"]}.launch-{price["date"]}',
                    'catalog_item_id': a['id'], 'catalog_item_version': version, 'meter': 'one_time',
                    'region': 'US',
                    'unit_price': {'amount': dec(price['usd']), 'currency': 'USD'},
                    'valid_from': date_ts(price['date']),
                    'provenance': {'source_uri': price['source'], 'checked_at': date_ts(day),
                                   'verification_status': 'unverified',
                                   'notes': f'{price["basis"]} (announced {price["date"]}); imported from '
                                            f'{ctx.cat_path}#{ptr}/price. A launch list price, not a current retail observation.'},
                    'conditions': [price['basis'], 'Graphics card only; excludes the rest of the machine, tax and shipping.'],
                    'price_type': 'list'})
        # whole machine (vNext system)
        mem_gb = h.get('vramGb') if h['memory'] == 'dedicated' else h.get('unifiedGb')
        spec = {
            'memory_type': fact(h['memory'], metric_class='spec', checked=day, pointer=f'{ptr}/memory'),
            'memory_gb': fact(mem_gb, unit='GB', metric_class='spec', checked=day, source=src0,
                              note=h.get('unifiedGbNote') or ('per GPU' if h['memory'] == 'dedicated' else 'unified pool'),
                              pointer=f'{ptr}/{"vramGb" if h["memory"] == "dedicated" else "unifiedGb"}'),
            'ram_configurable': fact(h['ramConfigurable'], metric_class='product_setting', pointer=f'{ptr}/ramConfigurable'),
            'memory_bandwidth_gb_s': bw,
            'peak_dense_fp16_tflops': tflops,
            'backends': fact(h['backends'], metric_class='spec', checked=day, pointer=f'{ptr}/backends',
                             extra={'default_backend': h['backend'],
                                    'v1_backends': sorted({BACKEND_V1[b] for b in h['backends']})}),
            'cpu': fact(h['cpu'], metric_class='spec', checked=day, pointer=f'{ptr}/cpu',
                        basis='assumed' if ('demo default' in h['cpu'] or 'assumed' in h['cpu']) else 'published'),
            'speed_class': fact(h['speedClass'], metric_class='product_setting', pointer=f'{ptr}/speedClass',
                                note='calibration class key used by engine fits'),
            'rated_power': fact(power.get('watts'), unit='W', metric_class='spec', source=power.get('source'),
                                checked=day, note=power.get('note'), pointer=f'{ptr}/power',
                                extra={k: power[k] for k in ('scope', 'idleWatts', 'platform') if k in power}),
            'scale_out': fact(h['scaleOut'], metric_class='product_setting', pointer=f'{ptr}/scaleOut',
                              note='max refers to catalog.assumptions keys'),
        }
        if 'gpuShare' in h:
            # an [assumption] note turns this into an assumption via fact(); otherwise it is the cited vendor figure
            spec['gpu_memory_share'] = fact(h['gpuShare'], unit='share of unified memory usable by the GPU',
                                            metric_class='spec', checked=day, note=h.get('gpuShareNote'),
                                            source=(src0 if not h.get('gpuShareNote') else None),
                                            pointer=f'{ptr}/gpuShare')
        if 'gpusPerMachine' in h:
            spec['gpus_per_machine'] = fact(h['gpusPerMachine'], metric_class='spec', checked=day,
                                            source=h['sources'][-1], pointer=f'{ptr}/gpusPerMachine')
        if link:
            spec['gpu_link'] = link
        if acc_ref:
            spec['accelerator_ref'] = acc_ref
        if 'host' in h:
            spec['host_ref'] = {'id': f'voice-builder.host.{h["host"]}', 'source_id': h['host']}
        sys_id = f'voice-builder.system.{h["id"]}'
        if price['usd'] is not None and price['scope'] == 'system':
            system_rates.append({
                'id': f'voice-builder.price.system.{h["id"]}.{price["date"]}',
                'catalog_item_id': sys_id, 'catalog_item_version': version, 'meter': 'one_time', 'region': 'US',
                'unit_price': {'amount': dec(price['usd']), 'currency': 'USD'},
                'valid_from': date_ts(price['date']),
                'provenance': {'source_uri': price['source'], 'checked_at': date_ts(price['date']),
                               'verification_status': 'unverified',
                               'notes': f'Observed store price on {price["date"]}; imported from {ctx.cat_path}#{ptr}/price.'},
                'conditions': [price['basis']], 'price_type': 'list'})
        elif price['usd'] is None:
            unpriced.append({'record_id': sys_id if price['scope'] == 'system' else (acc_ref or {}).get('id', sys_id),
                             'scope': price['scope'], 'state': 'unknown', 'reason': price['basis'],
                             'source_uri': price.get('source'), 'checked': price['date'],
                             'source_pointer': f'{ptr}/price'})
        presentation = {k: h[k] for k in ('label', 'short', 'spoken', 'word', 'describe', 'sub', 'icon', 'drawing',
                                          'bandwidth', 'bandwidthSpoken', 'pros', 'cons') if k in h}
        prov = [ctx.import_prov(ctx.cat_path, ptr)] + vendor_prov(
            [(u, None, None) for u in h['sources']] +
            [(h.get('tflopsFp16Source'), 'FP16 tensor rate', None), (power.get('source'), 'power', None),
             (price.get('source'), 'price', price['date'])], day)
        systems.append(vnext(ctx, id=sys_id, kind='system', record_class=rclass, name=h['label'], version=version,
                             source=ctx.src(ctx.cat_path, ptr, h['id']), provenance=prov, spec=spec,
                             presentation=presentation, crosswalk=xwalk or None,
                             proposals=['P4', 'P5', 'V-SYS'], notes=[rnote]))
    return v1_items, systems, rates, system_rates, unpriced


def provider_records(ctx, catalog):
    orgs = {}
    for i, m in enumerate(catalog['models']):
        orgs.setdefault(m['repo'].split('/')[0], []).append((i, m))
    day = '2026-12-02'  # catalog.about: Hugging Face API facts checked 2026-12-02
    if 'checked 2026-12-02' not in catalog['about']:
        raise ImportErrorDrift('catalog.about no longer states the 2026-12-02 Hugging Face check date')
    items = []
    for org, members in orgs.items():
        if org not in PROVIDERS:
            raise ImportErrorDrift(f'unmapped model publisher {org!r}')
        p = PROVIDERS[org]
        prov = [ctx.import_prov(ctx.cat_path, '/models')] + vendor_prov(
            [(f'https://huggingface.co/{org}', 'repository owner of ' + ', '.join(m['repo'] for _, m in members), None)], day)
        items.append(v1_item(ctx, id=p['id'], kind='model_provider', tier='T1',
                             name=f'{org} (Hugging Face model publisher)', version=day, spec={}, provenance=prov,
                             description='Publisher of open-weight model repositories cited by the voice-builder catalog. '
                                         'Derived from the owner of each model repository; no API offering is implied.',
                             extensions={'x_source': ctx.src(ctx.cat_path, '/models', None),
                                         'x_record_class': 'real_record', 'x_source_checked': day,
                                         'x_source_models': [f'/models/{i}' for i, _ in members],
                                         'x_crosswalk': p.get('crosswalk', [])}))
    return items, {org: PROVIDERS[org]['id'] for org in orgs}


def model_records(ctx, catalog, provider_ids):
    handled = {'id', 'speculative', 'shape', 'family', 'repo', 'l1', 'l2', 'created', 'params', 'paramsB',
               'activeParamsB', 'activeSource', 'experts', 'expertsNote', 'paramsSpoken', 'licence', 'notes',
               'spoken', 'describe', 'contextMax', 'kv', 'artifacts', 'goodFor', 'goodForNote', 'sources'}
    day = '2026-12-02'
    out = []
    for i, m in enumerate(catalog['models']):
        ptr = f'/models/{i}'
        require_keys('models', m, handled, ptr)
        hf = f'https://huggingface.co/{m["repo"]}'
        artifacts = []
        for j, a in enumerate(m['artifacts']):
            require_keys('models.artifacts', a, {'q', 'bits', 'gb', 'repo', 'format'}, f'{ptr}/artifacts/{j}')
            artifacts.append({
                'quantization': a['q'], 'bits': a['bits'], 'format': a['format'],
                'v1_format': FORMAT_V1.get(a['format'], 'other'), 'repository': a['repo'],
                'source_uri': f'https://huggingface.co/{a["repo"]}',
                'size': fact(a['gb'], unit='GB (10^9 bytes)', metric_class='observed', checked=day,
                             source=f'https://huggingface.co/api/models/{a["repo"]}',
                             note='total file size of every shard of this quantization (catalog.about)',
                             pointer=f'{ptr}/artifacts/{j}/gb'),
                'source_pointer': f'{ptr}/artifacts/{j}'})
        formats = sorted({FORMAT_V1.get(a['format'], 'other') for a in m['artifacts']})
        precisions = sorted({PRECISION_V1[a['q']] for a in m['artifacts'] if a['q'] in PRECISION_V1})
        org = m['repo'].split('/')[0]
        pspec = {'provider_ref': provider_ids[org], 'model_type': 'generative',
                 'context_window_tokens': m['contextMax'], 'access_modes': ['weights'], 'weight_access': 'open',
                 'model_formats': formats, 'license_ref': m['licence']}
        if precisions:
            pspec['supported_precisions'] = precisions
        spec = {
            'repository': fact(m['repo'], metric_class='spec', source=hf, checked=day, pointer=f'{ptr}/repo'),
            'created': fact(m['created'], metric_class='spec', source=f'https://huggingface.co/api/models/{m["repo"]}',
                            checked=day, pointer=f'{ptr}/created'),
            'license': fact(m['licence'], metric_class='spec', source=hf, checked=day, pointer=f'{ptr}/licence',
                            extra={'spdx_id': m['licence'] if m['licence'] in SPDX else None}),
            'family_ref': {'id': f'voice-builder.model_family.{m["family"]}', 'source_id': m['family']},
            'total_parameters_b': fact(m['paramsB'], unit='billion', metric_class='observed', checked=day,
                                       source=f'https://huggingface.co/api/models/{m["repo"]}',
                                       pointer=f'{ptr}/paramsB', extra={'display': m['params']}),
            'active_parameters_b': fact(m['activeParamsB'], unit='billion', metric_class='spec', checked=day,
                                        pointer=f'{ptr}/activeParamsB',
                                        extra={'derived_from': m['activeSource']},
                                        basis='inferred' if m['activeSource'] != 'config' else 'published'),
            'experts': fact(m.get('experts'), metric_class='spec', checked=day, note=m.get('expertsNote'),
                            pointer=f'{ptr}/experts'),
            'context_window_tokens': fact(m['contextMax'], unit='tokens', metric_class='spec', checked=day,
                                          source=f'{hf}/blob/main/config.json', pointer=f'{ptr}/contextMax'),
            'shape': lift(m['shape'], metric_class='spec', pointer=f'{ptr}/shape', default_checked=day),
            'attention_layout': lift(m['kv'], metric_class='spec', pointer=f'{ptr}/kv', default_checked=day),
            'artifacts': artifacts,
            'use_tags': fact(m['goodFor'], metric_class='product_setting', note=m['goodForNote'],
                             pointer=f'{ptr}/goodFor'),
        }
        if 'speculative' in m:
            sp = m['speculative']
            spec['speculative'] = lift(sp, metric_class='spec', pointer=f'{ptr}/speculative', default_checked=day)
            if 'measured' in sp:
                spec['speculative']['value'].pop('measured')
                spec['speculative_measured'] = [fact(x, metric_class='measured', source=x.get('source'),
                                                     checked=x.get('date'), pointer=f'{ptr}/speculative/measured/{k}')
                                                for k, x in enumerate(sp['measured'])]
        prov = [ctx.import_prov(ctx.cat_path, ptr)] + vendor_prov([(u, None, None) for u in m['sources']], day)
        out.append(vnext(ctx, id=f'voice-builder.model.{slug(m["repo"])}', kind='model', record_class='real_record',
                         name=m['describe'].split(':')[0], version=day, source=ctx.src(ctx.cat_path, ptr, m['id']),
                         provenance=prov, spec=spec,
                         presentation={k: m[k] for k in ('l1', 'l2', 'paramsSpoken', 'spoken', 'describe', 'notes')},
                         v1_projection=projection('model', pspec, V1_REQUIRED['model']),
                         proposals=['P6', 'P7', 'V-MODEL-REQ'],
                         notes=['Not emitted as a v1 CatalogItem: the source has no max_output_tokens and no '
                                'input/output modality lists, and v1 requires both. Values are not invented to pass '
                                'validation (research ADOPTION.md, T1 ai-model.md).']))
    return out


def engine_records(ctx, catalog):
    handled = {'id', 'kvCache', 'speculative', 'offloadModes', 'name', 'server', 'spoken', 'describe', 'formats',
               'backends', 'api', 'chatUi', 'pros', 'cons', 'bestFor', 'sources', 'concurrency', 'multiGpu',
               'decodeEfficiency', 'layerUs', 'moeLayerUs', 'calibration', 'memory', 'loading', 'offload',
               'offloadNote', 'runtimes'}
    out = []
    for i, e in enumerate(catalog['engines']):
        ptr = f'/engines/{i}'
        require_keys('engines', e, handled, ptr)
        checks = [x.get('checked') for x in (e.get('kvCache'), e.get('concurrency'), e.get('memory'), e.get('loading'),
                                             e.get('calibration')) if isinstance(x, dict) and x.get('checked')]
        day = max(checks)
        cal = e['calibration']
        cal_class = 'assumption' if marker(cal.get('note')) == 'assumed' else 'calibrated_fit'
        spec = {
            'server_command': fact(e['server'], metric_class='spec', pointer=f'{ptr}/server'),
            'formats': fact(e['formats'], metric_class='spec', pointer=f'{ptr}/formats',
                            extra={'v1_formats': sorted({FORMAT_V1[f] for f in e['formats']})}),
            'backends': fact(e['backends'], metric_class='spec', pointer=f'{ptr}/backends',
                             extra={'v1_backends': sorted({BACKEND_V1[b] for b in e['backends']})}),
            'api': fact(e['api'], metric_class='spec', pointer=f'{ptr}/api'),
            'chat_ui': fact(e['chatUi'], metric_class='spec', pointer=f'{ptr}/chatUi'),
            'decode_efficiency': fact(e['decodeEfficiency'], unit='share of peak bandwidth', metric_class=cal_class,
                                      source=cal.get('source'), checked=cal.get('checked'), pointer=f'{ptr}/decodeEfficiency'),
            'layer_us': fact(e['layerUs'], unit='µs per layer per decode step', metric_class=cal_class,
                             source=cal.get('source'), checked=cal.get('checked'), pointer=f'{ptr}/layerUs'),
            'moe_layer_us': fact(e['moeLayerUs'], unit='µs per MoE layer per decode step', metric_class=cal_class,
                                 source=cal.get('source'), checked=cal.get('checked'), pointer=f'{ptr}/moeLayerUs'),
            'calibration': fact({k: v for k, v in cal.items() if k not in ('note', 'source', 'checked')},
                                metric_class=cal_class, source=cal.get('source'), checked=cal.get('checked'),
                                note=cal.get('note'), pointer=f'{ptr}/calibration'),
        }
        if 'runtimes' in e:
            spec['runtime_support_tuples'] = fact(e['runtimes'], metric_class='spec', pointer=f'{ptr}/runtimes',
                                                  note='joint format x backend support (research T2-C04); the flat '
                                                       'formats/backends lists alone do not imply every pair')
        if 'offload' in e:
            spec['offload_modelled'] = fact(e['offload'], metric_class='product_setting', note=e.get('offloadNote'),
                                            pointer=f'{ptr}/offload')
        for key, name in (('kvCache', 'kv_cache_options'), ('concurrency', 'concurrency'), ('multiGpu', 'multi_gpu'),
                          ('memory', 'memory_allocation'), ('loading', 'model_loading'),
                          ('offloadModes', 'offload_modes'), ('speculative', 'speculative_decoding')):
            if key in e:
                spec[name] = lift(e[key], metric_class='spec', pointer=f'{ptr}/{key}')
        pspec = {'backends': sorted({BACKEND_V1[b] for b in e['backends']}),
                 'model_formats': sorted({FORMAT_V1[f] for f in e['formats']}),
                 'supports_multi_gpu': True}
        if not (e.get('multiGpu') or {}).get('split'):
            pspec.pop('supports_multi_gpu')
        sources = [(u, None, None) for u in e['sources']]
        for key in ('kvCache', 'speculative', 'offloadModes', 'concurrency', 'multiGpu', 'memory', 'loading', 'calibration'):
            x = e.get(key)
            if isinstance(x, dict) and x.get('source'):
                sources.append((x['source'], key, x.get('checked')))
        prov = [ctx.import_prov(ctx.cat_path, ptr)] + vendor_prov(sources, day)
        out.append(vnext(ctx, id=f'voice-builder.engine.{e["id"]}', kind='inference_engine', record_class='real_record',
                         name=e['name'], version=f'docs-{day}', source=ctx.src(ctx.cat_path, ptr, e['id']),
                         provenance=prov, spec=spec,
                         presentation={k: e[k] for k in ('name', 'spoken', 'describe', 'pros', 'cons', 'bestFor')},
                         v1_projection=projection('inference_engine', pspec, V1_REQUIRED['inference_engine']),
                         crosswalk=ENGINE_CROSSWALK.get(e['id']), proposals=['P8', 'P10', 'V-ENGINE-PIN'],
                         notes=['Not emitted as a v1 CatalogItem: the source states no weight/compute precisions '
                                '(v1 supported_precisions is required) and cites documentation without a release pin, '
                                'so the record version is the documentation check date.']))
    return out


def workload_records(ctx, catalog):
    handled = {'id', 'label', 'promptTokens', 'cachedShare', 'outputTokens', 'thinkSeconds', 'note', 'sources', 'checked'}
    out = []
    for i, u in enumerate(catalog['usageProfiles']):
        ptr = f'/usageProfiles/{i}'
        require_keys('usageProfiles', u, handled, ptr)
        day = u['checked']
        note = u['note']
        sourced, _, assumed = note.partition('[assumption]')
        prov = [ctx.import_prov(ctx.cat_path, ptr)]
        prov += vendor_prov([(s, sourced.strip() or None, None) for s in u['sources']], day)
        if assumed:
            prov.append({'checked_at': date_ts(day), 'verification_status': 'estimated',
                         'notes': '[assumption]' + assumed})
        token_basis = 'published' if u['sources'] else 'assumed'
        spec = {'workload_type': WORKLOAD_TYPE[u['id']], 'modalities': ['text'],
                'avg_input_tokens': u['promptTokens'], 'avg_output_tokens': u['outputTokens']}
        ext = {'x_source': ctx.src(ctx.cat_path, ptr, u['id']), 'x_record_class': 'workload_profile',
               'x_source_checked': day,
               'x_token_basis': fact({'avg_input_tokens': u['promptTokens'], 'avg_output_tokens': u['outputTokens']},
                                     metric_class='observed' if u['sources'] else 'assumption', basis=token_basis,
                                     source=(u['sources'][0] if u['sources'] else None), checked=day,
                                     note=sourced.strip() or None, pointer=ptr),
               'x_cached_input_share': fact(u['cachedShare'], unit='share of prompt tokens',
                                            metric_class='observed' if u['cachedShare'] else 'assumption',
                                            basis='published' if u['cachedShare'] else 'assumed', checked=day,
                                            pointer=f'{ptr}/cachedShare'),
               'x_think_seconds': fact(u['thinkSeconds'], unit='s between requests', metric_class='assumption',
                                       basis='assumed', checked=day, pointer=f'{ptr}/thinkSeconds'),
               'x_derived_fields': {'spec.modalities': 'text: the profile is token counts of text LLM requests; '
                                                       'the source has no modality field',
                                    'spec.workload_type': f'profile id {u["id"]!r} mapped to the v1 enum'},
               'x_proposals': ['V-WORKLOAD']}
        out.append(v1_item(ctx, id=f'voice-builder.workload.{u["id"]}', kind='workload', tier='T0',
                           name=f'{u["label"]} usage profile', version=day, spec=spec, provenance=prov,
                           description=note, extensions=ext))
    return out


def host_records(ctx, catalog):
    out = []
    for i, h in enumerate(catalog['hosts']):
        ptr = f'/hosts/{i}'
        require_keys('hosts', h, {'id', 'label', 'builds', 'memory', 'slots', 'p2p'}, ptr)
        mem = h['memory']
        day = mem.get('checked')
        slots = [lift(s, metric_class='spec', pointer=f'{ptr}/slots/{k}') for k, s in enumerate(h['slots'])]
        srcs = [(mem.get('source'), 'memory population', day)] + [(s.get('source'), 'slot wiring', day) for s in h['slots']]
        out.append(vnext(ctx, id=f'voice-builder.host.{h["id"]}', kind='host_platform', record_class='real_record',
                         name=h['label'], version=day, source=ctx.src(ctx.cat_path, ptr, h['id']),
                         provenance=[ctx.import_prov(ctx.cat_path, ptr)] + vendor_prov(srcs, day),
                         spec={'memory': lift(mem, metric_class='spec', pointer=f'{ptr}/memory'),
                               'slots': slots,
                               'p2p': fact(h['p2p'], metric_class='spec', pointer=f'{ptr}/p2p')},
                         crosswalk=[{'target': f'{HARDWARE_PR2}:catalog/proposed/build/{b}.json', 'target_id': b,
                                     'relation': 'reference_build'} for b in h['builds']],
                         proposals=['P5', 'V-SYS']))
    return out


def vocabulary_records(ctx, catalog):
    out = []
    members = {}
    for i, m in enumerate(catalog['models']):
        members.setdefault(m['family'], []).append(f'voice-builder.model.{slug(m["repo"])}')
    for i, f in enumerate(catalog['families']):
        ptr = f'/families/{i}'
        require_keys('families', f, {'id', 'name', 'spoken', 'describe', 'example'}, ptr)
        out.append(vnext(ctx, id=f'voice-builder.model_family.{f["id"]}', kind='model_family',
                         record_class='ui_vocabulary', name=f['name'], version=ctx.sha[:12],
                         source=ctx.src(ctx.cat_path, ptr, f['id']), provenance=[ctx.import_prov(ctx.cat_path, ptr)],
                         spec={'member_refs': members.get(f['id'], [])},
                         presentation={k: f[k] for k in ('name', 'spoken', 'describe', 'example')},
                         proposals=['V-FAMILY']))
    for i, n in enumerate(catalog['needs']):
        ptr = f'/needs/{i}'
        require_keys('needs', n, {'id', 'label', 'sub', 'icon', 'spoken', 'describe', 'purpose', 'tags'}, ptr)
        out.append(vnext(ctx, id=f'voice-builder.need.{n["id"]}', kind='need', record_class='ui_vocabulary',
                         name=n['label'], version=ctx.sha[:12], source=ctx.src(ctx.cat_path, ptr, n['id']),
                         provenance=[ctx.import_prov(ctx.cat_path, ptr)],
                         spec={'purpose': n['purpose'], 'use_tags': n['tags']},
                         presentation={k: n[k] for k in ('label', 'sub', 'icon', 'spoken', 'describe')},
                         proposals=['V-PRESET']))
    for i, d in enumerate(catalog['devices']):
        ptr = f'/devices/{i}'
        require_keys('devices', d, {'id', 'label', 'sub', 'icon', 'spoken', 'describe', 'hw', 'ram'}, ptr)
        out.append(vnext(ctx, id=f'voice-builder.device.{d["id"]}', kind='device_archetype', record_class='placeholder',
                         name=d['label'], version=ctx.sha[:12], source=ctx.src(ctx.cat_path, ptr, d['id']),
                         provenance=[ctx.import_prov(ctx.cat_path, ptr)],
                         spec={'default_system_ref': ({'id': f'voice-builder.system.{d["hw"]}', 'source_id': d['hw']}
                                                      if d['hw'] else None),
                               'default_ram_gb': fact(d['ram'], unit='GB', metric_class='assumption', basis='assumed',
                                                      pointer=f'{ptr}/ram') if d['ram'] is not None else None},
                         presentation={k: d[k] for k in ('label', 'sub', 'icon', 'spoken', 'describe')},
                         proposals=['V-PRESET'],
                         notes=['Generic answer to "what computer do you have"; the default system is a stand-in, '
                                'not a claim about the user\'s device.']))
    for i, r in enumerate(catalog['ram']):
        ptr = f'/ram/{i}'
        require_keys('ram', r, {'gb'}, ptr)
        out.append(vnext(ctx, id=f'voice-builder.ram_option.{r["gb"]}', kind='ram_option', record_class='ui_vocabulary',
                         name=f'{r["gb"]} GB system RAM', version=ctx.sha[:12], source=ctx.src(ctx.cat_path, ptr),
                         provenance=[ctx.import_prov(ctx.cat_path, ptr)], spec={'ram_gb': r['gb']},
                         proposals=['V-PRESET', 'P5']))
    for i, c in enumerate(catalog['contexts']):
        ptr = f'/contexts/{i}'
        require_keys('contexts', c, {'tokens', 'label', 'thousands', 'describe'}, ptr)
        out.append(vnext(ctx, id=f'voice-builder.context_option.{c["tokens"]}', kind='context_option',
                         record_class='ui_vocabulary', name=c['label'], version=ctx.sha[:12],
                         source=ctx.src(ctx.cat_path, ptr), provenance=[ctx.import_prov(ctx.cat_path, ptr)],
                         spec={'v1_selection_settings': {'kind': 'context_policy',
                                                         'settings': {'requested_context_tokens': c['tokens']}}},
                         presentation={k: c[k] for k in ('label', 'thousands', 'describe')},
                         proposals=['V-PRESET']))
    return out


def assumption_record(ctx, catalog):
    a = catalog['assumptions']
    bases = [k for k in a if not (k.endswith('Note') or k.endswith('Source'))]
    note_only = [k[:-4] for k in a if k.endswith('Note') and k[:-4] not in a]
    params = []
    covered = set()
    for base in bases + note_only:
        note, src = a.get(base + 'Note'), a.get(base + 'Source')
        has_value = base in a
        covered.update(k for k in (base, base + 'Note', base + 'Source') if k in a)
        if has_value:
            p = fact(a[base], metric_class='assumption', source=src, note=note,
                     basis=('assumed' if marker(note) == 'assumed' else ('published' if src else 'unknown')),
                     pointer=f'/assumptions/{base}')
            if not note and not src:
                p['note'] = 'no note or source in the catalog'
        else:
            p = fact(None, metric_class='assumption', note=note, basis='assumed', pointer=f'/assumptions/{base}Note',
                     extra={'note_only': True})
        params.append({'key': base, **p})
    if covered != set(a):
        raise ImportErrorDrift(f'assumption keys not covered: {sorted(set(a) - covered)}')
    return vnext(ctx, id='voice-builder.estimator.parameters', kind='estimator_parameter_set',
                 record_class='estimator_parameters', name='Voice-builder estimator parameters',
                 version=ctx.sha[:12], source=ctx.src(ctx.cat_path, '/assumptions'),
                 provenance=[ctx.import_prov(ctx.cat_path, '/assumptions')],
                 spec={'estimator_id': 'voice-builder-demo-estimator', 'estimator_version': ctx.sha,
                       'parameters': params},
                 proposals=['P10'],
                 notes=['Inputs of a formula estimator. They are assumptions or vendor peaks, not measurements; '
                        'derived estimates belong in ResourceEstimate with confidence "estimated".'])


def electricity_records(ctx, ele):
    day = ele['checked']
    sources, tariffs, by_region = [], [], {}
    for si, s in enumerate(ele['sources']):
        ptr = f'/sources/{si}'
        require_keys('electricity.sources', s,
                     {'id', 'name', 'title', 'url', 'data', 'released', 'period', 'periodShort', 'sector', 'taxes',
                      'note', 'currency', 'unit', 'scale', 'entries'}, ptr)
        label, start, end, basis = ELECTRICITY_PERIODS[s['id']]
        if label is not None and s.get('period') != label:
            raise ImportErrorDrift(f'{ptr}: period changed to {s.get("period")!r}; update ELECTRICITY_PERIODS')
        sources.append({'id': f'voice-builder.electricity_source.{s["id"]}', 'source_pointer': ptr,
                        **{k: s[k] for k in s if k != 'entries'}, 'entry_count': len(s['entries'])})
        for ei, x in enumerate(s['entries']):
            eptr = f'{ptr}/entries/{ei}'
            require_keys('electricity.entries', x, {'id', 'label', 'price', 'flag', 'from', 'to', 'period', 'periodShort'}, eptr)
            p_start, p_end = x.get('from', start), x.get('to', end)
            tid = f'voice-builder.electricity.{s["id"]}.{x["id"].lower()}' + (f'.{p_start}' if 'from' in x else '')
            rec = {
                'id': tid, 'meter': 'electricity_kwh', 'region_code': x['id'], 'label': x['label'],
                'sector': s['sector'],
                'unit_price': ({'amount': dec(Decimal(str(x['price'])) * Decimal(str(s['scale']))), 'currency': s['currency']}
                               if x['price'] is not None else None),
                'source_value': {'value': x['price'], 'unit': s['unit']},
                'period': {'start': p_start, 'end': p_end, 'label': x.get('period', s.get('period'))},
                'price_basis': basis, 'taxes': s['taxes'],
                'provenance': {'source_uri': s['url'], 'checked_at': date_ts(day), 'verification_status': 'unverified',
                               'notes': f'{s["title"]}; imported from {ctx.ele_path}#{eptr}'
                                        + (f'; released {s["released"]}' if s.get('released') else '')},
                'source': ctx.src(ctx.ele_path, eptr, x['id']),
            }
            if 'flag' in x:
                rec['source_flag'] = x['flag']
            if x['price'] is None:
                rec['state'] = 'unknown'
            tariffs.append(rec)
            by_region.setdefault(x['id'], []).append(tid)
    zones = []
    for zone, regions in ele['zones'].items():
        zones.append({'zone': zone, 'candidates': [{'region_code': r, 'tariff_refs': by_region.get(r, []),
                                                    'state': 'known' if r in by_region else 'unknown'}
                                                   for r in regions],
                      'source_pointer': '/zones/' + zone.replace('~', '~0').replace('/', '~1')})
    return {'schema_version': VNEXT_VERSION, 'contract_status': 'proposed', 'kind': 'electricity_tariff_set',
            'record_class': 'real_record', 'id': 'voice-builder.electricity', 'version': day,
            'source': ctx.src(ctx.ele_path, ''), 'about': ele['about'], 'default_region': ele['default'],
            'proposals': ['V-ENERGY'], 'sources': sources, 'tariffs': tariffs, 'zones': zones}


# --------------------------------------------------------------------------- build

def build(catalog, electricity, pin):
    counts = check_shape(catalog, electricity, pin)
    ctx = Ctx(pin)
    accel, systems, rates, system_rates, unpriced = hardware_records(ctx, catalog)
    providers, provider_ids = provider_records(ctx, catalog)
    models = model_records(ctx, catalog, provider_ids)
    engines = engine_records(ctx, catalog)
    workloads = workload_records(ctx, catalog)
    hosts = host_records(ctx, catalog)
    vocab = vocabulary_records(ctx, catalog)
    params = assumption_record(ctx, catalog)
    elec = electricity_records(ctx, electricity)

    items = providers + accel + workloads
    ids = [(x['id'], x['version']) for x in items]
    if len(ids) != len(set(ids)):
        raise ImportErrorDrift('duplicate v1 id/version')
    snapshot = {'schema_version': V1, 'id': f'voice-builder.catalog.{ctx.sha[:12]}', 'revision': 1,
                'captured_at': ctx.commit_time, 'items': items}
    pricebook = {'schema_version': V1, 'id': f'voice-builder.prices.{ctx.sha[:12]}', 'revision': 1,
                 'captured_at': ctx.commit_time, 'rates': rates}
    vrecords = models + engines + systems + hosts + vocab + [params]
    vids = [x['id'] for x in vrecords]
    if len(vids) != len(set(vids)):
        raise ImportErrorDrift('duplicate vNext id')
    vnext_doc = {'schema_version': VNEXT_VERSION, 'contract_status': 'proposed',
                 'source': {k: pin[k] for k in ('repository', 'pull_request', 'commit', 'commit_time')},
                 'source_about': catalog['about'],
                 'records': vrecords,
                 'pricebook_proposed': {'meter_note': 'v1 Pricebook rate shape; catalog_item_id points at proposed '
                                                      'system records, so these rates cannot enter a v1 Pricebook yet',
                                        'rates': system_rates},
                 'unpriced': unpriced}

    def by(records, key):
        out = {}
        for r in records:
            out[r[key]] = out.get(r[key], 0) + 1
        return dict(sorted(out.items()))

    report = {
        'source': {k: pin[k] for k in ('repository', 'pull_request', 'pull_request_url', 'commit', 'commit_time')},
        'files': pin['files'], 'contract': pin['contract'],
        'source_counts': counts,
        'drift': 'none (source counts equal source.json expected_counts)',
        'reconciliation': [
            {'section': 'models', 'source': counts['catalog.models'], 'v1': 0, 'vnext': len(models),
             'v1_derived': {'model_provider': len(providers)}},
            {'section': 'models.artifacts', 'source': counts['catalog.models.artifacts'],
             'vnext_embedded': sum(len(m['spec']['artifacts']) for m in models)},
            {'section': 'hardware', 'source': counts['catalog.hardware'], 'v1': len(accel), 'vnext': len(systems),
             'note': 'every entry is a vNext system; the GPU card of the 5 dedicated-memory entries is also a v1 accelerator'},
            {'section': 'hardware.price', 'source': counts['catalog.hardware'], 'v1_rates': len(rates),
             'vnext_rates': len(system_rates), 'unpriced': len(unpriced)},
            {'section': 'engines', 'source': counts['catalog.engines'], 'v1': 0, 'vnext': len(engines)},
            {'section': 'usageProfiles', 'source': counts['catalog.usageProfiles'], 'v1': len(workloads), 'vnext': 0},
            {'section': 'hosts', 'source': counts['catalog.hosts'], 'vnext': len(hosts)},
            {'section': 'families', 'source': counts['catalog.families'],
             'vnext': sum(1 for r in vocab if r['kind'] == 'model_family')},
            {'section': 'needs', 'source': counts['catalog.needs'], 'vnext': sum(1 for r in vocab if r['kind'] == 'need')},
            {'section': 'devices', 'source': counts['catalog.devices'],
             'vnext': sum(1 for r in vocab if r['kind'] == 'device_archetype')},
            {'section': 'ram', 'source': counts['catalog.ram'], 'vnext': sum(1 for r in vocab if r['kind'] == 'ram_option')},
            {'section': 'contexts', 'source': counts['catalog.contexts'],
             'vnext': sum(1 for r in vocab if r['kind'] == 'context_option')},
            {'section': 'assumptions', 'source': counts['catalog.assumptions.keys'],
             'vnext_parameters': len(params['spec']['parameters']), 'note': 'value, Note and Source keys grouped per parameter'},
            {'section': 'electricity.sources', 'source': counts['electricity.sources'], 'vnext': len(elec['sources'])},
            {'section': 'electricity.entries', 'source': counts['electricity.sources.entries'], 'vnext': len(elec['tariffs'])},
            {'section': 'electricity.zones', 'source': counts['electricity.zones'], 'vnext': len(elec['zones'])},
        ],
        'v1': {'catalog_items_by_kind': by(items, 'kind'), 'pricebook_rates': len(rates)},
        'vnext': {'records_by_kind': by(vrecords, 'kind'), 'records_by_class': by(vrecords, 'record_class'),
                  'models_missing_v1_fields': sorted({f for m in models for f in m['v1_projection']['missing_required']}),
                  'engines_missing_v1_fields': sorted({f for e in engines for f in e['v1_projection']['missing_required']})},
    }
    return {
        'v1/catalog-snapshot.json': snapshot,
        'v1/pricebook.json': pricebook,
        'vnext/records.json': vnext_doc,
        'vnext/electricity.json': elec,
        'import-report.json': report,
    }


def dumps(obj):
    return json.dumps(obj, indent=2, ensure_ascii=False) + '\n'


# --------------------------------------------------------------------------- io

def read_sources(args, pin):
    data = {}
    for key in ('catalog', 'electricity'):
        f = pin['files'][key]
        explicit = getattr(args, key)
        if explicit:
            raw = Path(explicit).read_bytes()
        else:
            raw = subprocess.run(['git', '-C', args.website, 'show', f'{pin["commit"]}:{f["path"]}'],
                                 check=True, capture_output=True).stdout
        digest = hashlib.sha256(raw).hexdigest()
        if digest != f['sha256'] and not args.allow_unpinned:
            raise ImportErrorDrift(f'{f["path"]}: sha256 {digest} differs from pinned {f["sha256"]}')
        data[key] = json.loads(raw.decode('utf-8'))
    return data['catalog'], data['electricity']


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--website', help='checkout of pick-your-ai-website holding the pinned commit')
    ap.add_argument('--catalog', help='catalog.json path instead of reading the pinned git object')
    ap.add_argument('--electricity', help='electricity.json path instead of reading the pinned git object')
    ap.add_argument('--out', default=str(HERE / 'out'))
    ap.add_argument('--check', action='store_true', help='compare with existing outputs instead of writing')
    ap.add_argument('--allow-unpinned', action='store_true', help='accept inputs whose hash differs from source.json')
    args = ap.parse_args(argv)
    if not args.website and not (args.catalog and args.electricity):
        ap.error('give --website, or both --catalog and --electricity')
    pin = json.loads(PIN_FILE.read_text(encoding='utf-8'))
    try:
        catalog, electricity = read_sources(args, pin)
        outputs = build(catalog, electricity, pin)
    except ImportErrorDrift as exc:
        print(f'IMPORT FAILED: {exc}', file=sys.stderr)
        return 2
    out = Path(args.out)
    stale = []
    for rel, obj in outputs.items():
        path = out / rel
        text = dumps(obj)
        if args.check:
            if not path.exists() or path.read_text(encoding='utf-8') != text:
                stale.append(rel)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding='utf-8')
    if stale:
        print('STALE outputs (rerun without --check): ' + ', '.join(stale), file=sys.stderr)
        return 1
    rep = outputs['import-report.json']
    print(('CHECKED ' if args.check else 'WROTE ') + str(out))
    print('v1 items:', json.dumps(rep['v1']['catalog_items_by_kind']), 'rates:', rep['v1']['pricebook_rates'])
    print('vNext records:', json.dumps(rep['vnext']['records_by_kind']))
    return 0


if __name__ == '__main__':
    sys.exit(main())
