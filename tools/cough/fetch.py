"""Downloads the approved sets into DATA/downloads/, records their SHA-256, and extracts each
into a new folder of its own under DATA/extracted/. Archives are untrusted: only tar and zip,
read by their first bytes, and no entry that climbs out or is a link.

usage: fetch.py --data DIR [--final] | --self-test
"""

import argparse
import csv
import hashlib
import io
import json
import os
import shutil
import stat
import tarfile
import tempfile
import urllib.request
import zipfile

LEARNING = {
    'train-clean-5.tar.gz': 'https://www.openslr.org/resources/31/train-clean-5.tar.gz',
    'public_dataset_v3.zip':
        'https://zenodo.org/records/7024894/files/public_dataset_v3.zip?download=1',
}
# Downloaded only for the one final run.
FINAL = {
    'dev-clean-2.tar.gz': 'https://www.openslr.org/resources/31/dev-clean-2.tar.gz',
}
ESC50 = 'https://raw.githubusercontent.com/karolpiczak/ESC-50/master/'
SIZES = {'train-clean-5.tar.gz': 332954390, 'public_dataset_v3.zip': 2297542075}
MD5 = {'public_dataset_v3.zip': '7c6cdf184748a2600538c331ba0ba718'}


def digest(path, kind):
    made = hashlib.new(kind)
    with open(path, 'rb') as file:
        for block in iter(lambda: file.read(1 << 20), b''):
            made.update(block)
    return made.hexdigest()


def download(url, path):
    if os.path.exists(path):
        return
    part = path + '.part'
    with urllib.request.urlopen(url, timeout=600) as answer, open(part, 'wb') as file:
        shutil.copyfileobj(answer, file)
    os.replace(part, path)


def safe(root, name):
    """Where the entry `name` may be written under `root`; refuses one that would climb out."""
    parts = name.replace('\\', '/').split('/')
    path = os.path.realpath(os.path.join(root, name))
    if (os.path.isabs(name) or name.startswith(('/', '\\')) or '..' in parts or ':' in name
            or not path.startswith(os.path.realpath(root) + os.sep)):
        raise ValueError('unsafe entry: ' + name)
    return path


def extract(archive, root):
    """Extracts a tar or zip into `root`, which is new (a finished one is kept)."""
    done = root + '.done'
    if os.path.exists(done):
        return
    shutil.rmtree(root, ignore_errors=True)
    os.makedirs(root)
    with open(archive, 'rb') as file:
        head = file.read(4)
    if head == b'PK\x03\x04':
        with zipfile.ZipFile(archive) as zipped:
            for info in zipped.infolist():
                safe(root, info.filename)
                kind = stat.S_IFMT(info.external_attr >> 16)
                if kind not in (0, stat.S_IFREG, stat.S_IFDIR):
                    raise ValueError('not a file: ' + info.filename)
            zipped.extractall(root)
    elif head[:2] == b'\x1f\x8b':
        with tarfile.open(archive, 'r:gz') as tar:
            for member in tar:
                safe(root, member.name)
                if not (member.isfile() or member.isdir()):
                    raise ValueError('not a file: ' + member.name)
                tar.extract(member, root, filter='data')
    else:
        raise ValueError('neither tar nor zip: ' + archive)
    open(done, 'w').close()


def get(data, name, url):
    path = os.path.join(data, 'downloads', name)
    download(url, path)
    if name in SIZES and os.path.getsize(path) != SIZES[name]:
        raise SystemExit(f'{name} is not the size described')
    if name in MD5 and digest(path, 'md5') != MD5[name]:
        raise SystemExit(f'{name} does not have the checksum described')
    with open(path + '.sha256', 'w') as file:
        file.write(digest(path, 'sha256') + '\n')
    return path


def esc50(data):
    """Only the coughing clips (ESC-50's class 24)."""
    root = os.path.join(data, 'extracted', 'esc50')
    os.makedirs(root, exist_ok=True)
    with urllib.request.urlopen(ESC50 + 'meta/esc50.csv', timeout=120) as answer:
        rows = list(csv.DictReader(io.StringIO(answer.read().decode())))
    names = sorted(r['filename'] for r in rows if r['target'] == '24')
    if len(names) != 40:
        raise SystemExit(f'ESC-50 is not as described: {len(names)} cough clips')
    sums = {}
    for name in names:
        if not name.endswith('-24.wav') or os.path.basename(name) != name:
            raise SystemExit('unexpected name: ' + name)
        path = os.path.join(root, name)
        download(ESC50 + 'audio/' + name, path)
        sums[name] = digest(path, 'sha256')
    with open(os.path.join(data, 'downloads', 'esc50.sha256.json'), 'w') as file:
        json.dump(sums, file, indent=1)


def self_test():
    with tempfile.TemporaryDirectory() as folder:
        bad_tar, bad_zip = os.path.join(folder, 'a.tar.gz'), os.path.join(folder, 'a.zip')
        with tarfile.open(bad_tar, 'w:gz') as tar:
            info = tarfile.TarInfo('../out')
            info.size = 1
            tar.addfile(info, io.BytesIO(b'x'))
        with zipfile.ZipFile(bad_zip, 'w') as zipped:
            zipped.writestr('../out', 'x')
        link = os.path.join(folder, 'b.tar.gz')
        with tarfile.open(link, 'w:gz') as tar:
            info = tarfile.TarInfo('link')
            info.type, info.linkname = tarfile.SYMTYPE, '/etc'
            tar.addfile(info)
        for number, archive in enumerate((bad_tar, bad_zip, link)):
            try:
                extract(archive, os.path.join(folder, str(number)))
            except ValueError:
                continue
            raise SystemExit('taken: ' + archive)
        assert not os.path.exists(os.path.join(folder, 'out'))
    print('fetch.py: refused all three')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data')
    parser.add_argument('--final', action='store_true')
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    data = os.path.abspath(args.data)
    os.makedirs(os.path.join(data, 'downloads'), exist_ok=True)
    if args.final:
        for name, url in FINAL.items():
            extract(get(data, name, url), os.path.join(data, 'extracted', name.split('.')[0]))
        esc50(data)
        return None
    tar = get(data, 'train-clean-5.tar.gz', LEARNING['train-clean-5.tar.gz'])
    extract(tar, os.path.join(data, 'extracted', 'train-clean-5'))
    # COUGHVID stays zipped: prepare.py reads the clips it wants out of it.
    get(data, 'public_dataset_v3.zip', LEARNING['public_dataset_v3.zip'])
    return None


if __name__ == '__main__':
    main()
