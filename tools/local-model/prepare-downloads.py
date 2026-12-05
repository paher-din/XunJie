"""Turn verified offline WePM packs into Windows desktop media with pinned online weights."""

import argparse
import copy
import hashlib
import json
import shutil
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile


# The ModelScope revisions and LFS checksums are from Tencent's WeChat-Vision release.
SOURCES = {
    'gguf': ('WePocketModel1.0-4B-GGUF', '0ffca969c35285d492beba49bc086b972a0615c7', {
        'language-Q4_K_M.gguf': '5fec84c076a127308a6f0993997744b953f1156c592f9f10c69cb21632636d14',
        'multimodal-BF16.gguf': 'bb9377846cc82a1454c48bee16ad62beb2d2382a31245dee7383eaeb5a0e37e7',
    }),
    'cuda': ('WePocketModel1.0-4B', 'd425337e90192c0009ec5dc81d1442ce101b4fb9', {
        'model-00001-of-00005.safetensors': '9793118217b2a4a48888aff6a6264f4ea9d635700f3ea0a8e1acdf38d3765518',
        'model-00002-of-00005.safetensors': 'ed80e3c00abd991025d1cb5ae7c972d1695633e82d872c4354a474e545a7e2ee',
        'model-00003-of-00005.safetensors': '3c1f304b330be5a93dcd0ba2eec9776b58dd1bcdc6b2e1124b3f2595e0bacfb5',
        'model-00004-of-00005.safetensors': '7e893be4da1b68dafc05e011ddd1cc162f11c4fbdbd9c216996abaf05b533c63',
        'model-00005-of-00005.safetensors': 'f0aacf8cc4704da180f545e8b58ad07801fb3e69372f272319c521071ac146f9',
        'unimodel_aux.safetensors': '32e378afa0f94fa5a427cdd3c1af8de94b4073c4d6077133d8fefad6e52567bf',
    }),
}
# Official PyTorch cu128 wheel index digest, also used for the NJU mirror.
TORCH = {'kind': 'pytorch', 'bytes': 2867408009,
         'sha256': '4d1b0b49c54223c7c04050b49eac141d77b6edbc34aea1dfc74a6fdb661baa8c',
         'url': 'https://mirror.nju.edu.cn/pytorch/whl/cu128/torch-2.10.0%2Bcu128-cp313-cp313-win_amd64.whl'}


def digest(stream):
    return hashlib.file_digest(stream, 'sha256').hexdigest()


def validate_runtime_url_base(value):
    parsed = urlsplit(value)
    if parsed.scheme != 'https' or not parsed.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('--runtime-url-base must be a clean https:// URL without credentials, query, or fragment')
    return value.rstrip('/')


def prepare(profile, media, output, runtime_url_base=None):
    backend = profile['backend']
    model, revision, hashes = SOURCES[backend]
    source = media / (profile['sha256'] + '.zip')
    with source.open('rb') as stream:
        if source.stat().st_size != profile['bytes'] or digest(stream) != profile['sha256']:
            raise ValueError(f'Invalid {backend} source archive')
    weights = []
    with tempfile.TemporaryDirectory(dir=output) as work:
        runtime = Path(work) / 'runtime.zip'
        with ZipFile(source) as original, ZipFile(runtime, 'w', allowZip64=True) as bundle:
            if backend == 'cuda':
                original.getinfo('python/Lib/site-packages/torch-2.10.0+cu128.dist-info/WHEEL')
            for entry in original.infolist():
                name = entry.filename.removeprefix('weights/')
                if entry.filename == 'weights/' + name and name in hashes:
                    with original.open(entry) as data:
                        if digest(data) != hashes[name]:
                            raise ValueError(f'{name} differs from the pinned ModelScope revision')
                    weights.append({'kind': 'weight', 'name': name, 'bytes': entry.file_size, 'sha256': hashes[name],
                                    'url': f'https://modelscope.cn/models/WeChat-Vision/{model}/resolve/{revision}/{name}'})
                elif backend != 'cuda' or not entry.filename.startswith('python/Lib/site-packages/torch/'):
                    with original.open(entry) as data, bundle.open(copy.copy(entry), 'w') as dest:
                        shutil.copyfileobj(data, dest, 1024 * 1024)
        if {part['name'] for part in weights} != set(hashes):
            raise ValueError(f'Missing published weights in {backend} source archive')
        with runtime.open('rb') as data:
            runtime_hash = digest(data)
        runtime_part = {'kind': 'runtime', 'sha256': runtime_hash, 'bytes': runtime.stat().st_size}
        if runtime_url_base:
            runtime_part['url'] = f'{runtime_url_base}/{runtime_hash}.zip'
        parts = [runtime_part, *weights]
        if backend == 'cuda':
            parts.append(TORCH)
        runtime.replace(output / (runtime_hash + '.zip'))
    # The installation directory identifies the ordered set of pinned files.
    identity = hashlib.sha256(''.join(part['sha256'] for part in parts).encode('ascii')).hexdigest()
    return {'backend': backend, 'sha256': identity, 'bytes': sum(part['bytes'] for part in parts),
            'unpackedBytes': profile['unpackedBytes'], 'parts': parts}


def prepare_from_catalog(catalog_path, runtime_url_base):
    data = json.loads(catalog_path.read_text('utf-8'))
    if data.get('version') != 1:
        raise ValueError('Expected version 1 catalog')
    profiles = data.get('profiles', [])
    if sorted(p['backend'] for p in profiles) != ['cuda', 'gguf']:
        raise ValueError('Both CUDA and GGUF packs are required')
    catalog_dir = catalog_path.parent
    result = []
    for profile in profiles:
        parts = copy.deepcopy(profile.get('parts') or [])
        if not parts or parts[0].get('kind') != 'runtime':
            raise ValueError(f'Expected parts starting with runtime for {profile.get("backend")}')
        runtime = parts[0]
        runtime_hash = runtime['sha256']
        local_runtime = catalog_dir / (runtime_hash + '.zip')
        if local_runtime.is_file():
            with local_runtime.open('rb') as stream:
                if local_runtime.stat().st_size != runtime['bytes'] or digest(stream) != runtime_hash:
                    raise ValueError(f'Invalid local runtime archive: {runtime_hash}.zip')
        if runtime_url_base:
            runtime['url'] = f'{runtime_url_base}/{runtime_hash}.zip'
        elif not runtime.get('url'):
            raise ValueError('Pass --runtime-url-base to attach hosted runtime URLs')
        identity = hashlib.sha256(''.join(part['sha256'] for part in parts).encode('ascii')).hexdigest()
        if identity != profile['sha256'] or sum(part['bytes'] for part in parts) != profile['bytes']:
            raise ValueError(f'Profile checksum or byte total mismatch for {profile["backend"]}')
        result.append({**profile, 'parts': parts})
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    source_group = parser.add_mutually_exclusive_group(required=True)
    source_group.add_argument('--media', type=Path)
    source_group.add_argument('--catalog', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--runtime-url-base', type=str)
    args = parser.parse_args()
    runtime_url_base = validate_runtime_url_base(args.runtime_url_base) if args.runtime_url_base else None
    if args.catalog and not runtime_url_base:
        parser.error('--catalog requires --runtime-url-base')
    source_dir = args.media if args.media else args.catalog.parent
    if args.out.resolve() == source_dir.resolve():
        parser.error('Choose an output directory separate from the source')
    args.out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.out) as work:
        if args.media:
            profiles = json.loads((args.media / 'catalog.json').read_text('utf-8'))['profiles']
            if sorted(p['backend'] for p in profiles) != ['cuda', 'gguf']:
                parser.error('Both CUDA and GGUF packs are required')
            result = [prepare(p, args.media, args.out, runtime_url_base) for p in profiles]
        else:
            result = prepare_from_catalog(args.catalog, runtime_url_base)
        catalog = Path(work) / 'catalog.json'
        catalog.write_text(json.dumps({'version': 1, 'profiles': result}, indent=2) + '\n', 'utf-8')
        catalog.replace(args.out / 'catalog.json')
