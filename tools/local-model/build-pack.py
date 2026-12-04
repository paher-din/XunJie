"""Build a relocatable Windows x64 model pack from a verified WePM installation."""

import argparse
import hashlib
import json
import os
import tempfile
from importlib.metadata import distributions
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile


PYTHON_SHA256 = '76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['embed', 'site', 'sdk', 'weights', 'out']:
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--backend', choices=['cuda', 'gguf'], required=True)
    parser.add_argument('--native', type=Path)
    parser.add_argument('--native-license', type=Path)
    args = parser.parse_args()
    if digest(args.embed) != PYTHON_SHA256:
        raise ValueError('Expected official CPython 3.13.12 x64 embeddable zip')
    args.out.mkdir(parents=True, exist_ok=True)
    site = args.site.resolve(strict=True)
    packages = list(distributions(path=[str(site)]))
    versions = {d.metadata['Name'].lower(): d.version for d in packages}
    if not versions.get('torch', '').startswith('2.10.0') or versions.get('transformers') != '5.3.0':
        raise ValueError('Unexpected SDK dependencies')
    if (args.backend == 'cuda') != ('+cu128' in versions['torch']):
        raise ValueError('Wrong PyTorch backend')
    with tempfile.TemporaryDirectory(dir=args.out) as scratch_dir:
        scratch = Path(scratch_dir)
        archive = scratch / 'model.zip'
        with ZipFile(archive, 'w', compression=ZIP_DEFLATED, compresslevel=1, allowZip64=True) as pack:
            with ZipFile(args.embed) as embed:
                for name in embed.namelist():
                    content = embed.read(name)
                    if name == 'python313._pth':
                        content = b'python313.zip\n.\nLib/site-packages\n../bridge\nimport site\n'
                    pack.writestr('python/' + name, content)
            # Include files owned by wheels, not unrelated files from the build user's home.
            files = set()
            for package in packages:
                if package.metadata['Name'].lower() == 'pip':
                    continue
                for entry in package.files or []:
                    path = package.locate_file(entry).resolve()
                    if path.is_relative_to(site) and path.is_file() and '__pycache__' not in path.parts and path.suffix != '.pyc':
                        files.add(path)
            for path in sorted(files):
                pack.write(path, 'python/Lib/site-packages/' + path.relative_to(site).as_posix())
            for name in ['wepm_server.py', 'wepm_runtime.py']:
                pack.write(Path(__file__).parent / name, 'bridge/' + name)
            for name in ['checkpoint.py', 'common.py', 'gguf_runtime.py', 'model_source.py', 'runtime.py']:
                pack.write(args.sdk / name, 'sdk/' + name)
            for path in sorted((args.sdk / 'runtime_sources').glob('*.py')):
                pack.write(path, 'sdk/runtime_sources/' + path.name)
            pack.write(args.sdk.parent / 'LICENSE', 'licenses/WePocketModel.txt')
            if args.backend == 'gguf':
                if not args.native:
                    raise ValueError('GGUF requires --native')
                for name in ['wepm_gguf.dll', 'llama.dll', 'ggml.dll', 'ggml-base.dll', 'ggml-cpu.dll']:
                    pack.write(args.native / name, 'native/' + name)
                if not (args.weights / 'language-Q4_K_M.gguf').is_file():
                    raise ValueError('Missing Q4_K_M language weights')
                license_file = args.native_license or args.native.parent / 'LICENSE'
                if not license_file.is_file():
                    parser.error('Pass the pinned llama.cpp MIT license with --native-license')
                pack.write(license_file, 'licenses/llama.cpp.txt')
            elif not (args.weights / 'model.safetensors.index.json').is_file():
                raise ValueError('Missing sharded BF16 weights')
            for path in sorted(args.weights.rglob('*')):
                rel = path.relative_to(args.weights)
                if path.is_file() and not any(part.startswith('.') or part == '__pycache__' for part in rel.parts) and (
                    path.suffix in {'.json', '.safetensors', '.jinja', '.py'} or path.name in {'LICENSE.txt', 'language-Q4_K_M.gguf', 'multimodal-BF16.gguf'}
                ):
                    pack.write(path, 'weights/' + rel.as_posix(), compress_type=ZIP_STORED)
            unpacked = sum(info.file_size for info in pack.infolist())
        sha = digest(archive)
        record = dict(backend=args.backend, sha256=sha, bytes=archive.stat().st_size, unpackedBytes=unpacked)
        archive.replace(args.out / (sha + '.zip'))
        catalog = args.out / 'catalog.json'
        previous = json.loads(catalog.read_text('utf-8'))['profiles'] if catalog.exists() else []
        manifest = dict(version=1, profiles=[row for row in previous if row['backend'] != args.backend] + [record])
        temp = scratch / 'catalog.json'
        temp.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
        os.replace(temp, catalog)
        print(json.dumps(record), flush=True)


if __name__ == '__main__':
    main()
