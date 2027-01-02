"""Decodes what learning and tuning use to 48 kHz float32 and writes a manifest of each. With
--final, the same for the final test's two sets, and only then. Resumable.

COUGHVID has no speakers: a clip goes to learning or tuning by a hash of its name, and
LibriSpeech's speakers by a hash of theirs.

usage: prepare.py --data DIR [--final] | --self-test
"""

import argparse
import hashlib
import json
import os
import random
import sys
import tempfile
import zipfile

import av
import numpy as np

# -I leaves the script's own folder out of the path.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fetch import safe  # noqa: E402

RATE = 48000
# A clip counts as holding a cough from this score of COUGHVID's own, and as holding none under
# the other.
COUGH, NONE = 0.8, 0.05
CLIPS = {'learn': {'cough': 7000, 'noncough': 2500}, 'tune': {'cough': 1500, 'noncough': 500}}
LONGEST = 12 * RATE


def bucket(key):
    """'tune' for one in five, by a hash of the name."""
    return 'tune' if hashlib.sha256(key.encode()).digest()[0] < 52 else 'learn'


def decode(path):
    out = []
    with av.open(path) as container:
        resampler = av.AudioResampler(format='flt', layout='mono', rate=RATE)
        for frame in container.decode(audio=0):
            out += [f.to_ndarray()[0] for f in resampler.resample(frame)]
        out += [f.to_ndarray()[0] for f in resampler.resample(None)]
    return np.concatenate(out).astype('<f4') if out else np.zeros(0, '<f4')


def keep(samples, path):
    samples.tofile(path + '.part')
    os.replace(path + '.part', path)


def coughvid(data):
    folder = os.path.join(data, 'decoded', 'coughvid')
    raw = os.path.join(data, 'extracted', 'coughvid')
    os.makedirs(folder, exist_ok=True)
    os.makedirs(raw, exist_ok=True)
    items = []
    with zipfile.ZipFile(os.path.join(data, 'downloads', 'public_dataset_v3.zip')) as zipped:
        audio, metas = {}, []
        for info in zipped.infolist():
            safe(raw, info.filename)
            stem, ext = os.path.splitext(info.filename)
            if ext in ('.webm', '.ogg'):
                audio[stem] = info.filename
            elif ext == '.json':
                metas.append(info.filename)
        metas = sorted(n for n in metas if os.path.splitext(n)[0] in audio)
        random.Random(1).shuffle(metas)
        counts = {split: {kind: 0 for kind in CLIPS[split]} for split in CLIPS}
        for name in metas:
            if all(counts[s][k] >= CLIPS[s][k] for s in CLIPS for k in CLIPS[s]):
                break
            stem = os.path.splitext(name)[0]
            clip = os.path.basename(stem)
            split = bucket(clip)
            score = float(json.loads(zipped.read(name)).get('cough_detected') or 0)
            kind = 'cough' if score >= COUGH else 'noncough' if score < NONE else None
            if kind is None or counts[split][kind] >= CLIPS[split][kind]:
                continue
            out = os.path.join(folder, clip + '.f32')
            if not os.path.exists(out):
                target = safe(raw, audio[stem])
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with open(target, 'wb') as file:
                    file.write(zipped.read(audio[stem]))
                try:
                    samples = decode(target)[:LONGEST]
                except (av.error.FFmpegError, IndexError):
                    continue
                finally:
                    os.remove(target)
                if len(samples) < RATE // 2 or not np.isfinite(samples).all() or not samples.any():
                    continue
                keep(samples, out)
            counts[split][kind] += 1
            items.append({'split': split, 'kind': kind, 'id': clip, 'file': out})
    print('COUGHVID', counts, flush=True)
    return items


def speakers(root):
    """Each speaker's files under a LibriSpeech folder."""
    found = {}
    for folder, _, files in os.walk(root):
        for name in files:
            if name.endswith('.flac'):
                found.setdefault(name.split('-')[0], []).append(os.path.join(folder, name))
    return {speaker: sorted(paths) for speaker, paths in sorted(found.items())}


def speech(data, name, split_of):
    folder = os.path.join(data, 'decoded', name)
    os.makedirs(folder, exist_ok=True)
    items = []
    for speaker, paths in speakers(os.path.join(data, 'extracted', name)).items():
        out = os.path.join(folder, speaker + '.f32')
        if not os.path.exists(out):
            keep(np.concatenate([decode(path) for path in paths]), out)
        items.append({'split': split_of(speaker), 'kind': 'speech', 'id': speaker,
                      'speaker': speaker, 'file': out})
    print(name, len(items), 'speakers', flush=True)
    return items


def check(learn, tune, final=()):
    """No speaker or clip in two of learning, tuning, and the final test, and no file of the
    final test's in a manifest of the others."""
    sets = [{(i['kind'] == 'speech', i['id']) for i in items} for items in (learn, tune, final)]
    for a in range(3):
        for b in range(a + 1, 3):
            both = sets[a] & sets[b]
            if both:
                raise SystemExit(f'in two sets: {sorted(both)[:3]}')
    for item in (*learn, *tune):
        path = item['file'].replace('\\', '/')
        if '/dev-clean-2/' in path or '/esc50/' in path:
            raise SystemExit('a final test file outside the final test: ' + path)


def write(data, name, items):
    with open(os.path.join(data, name), 'w') as file:
        json.dump(items, file)


def read(data, name):
    with open(os.path.join(data, name)) as file:
        return json.load(file)


def self_test():
    with tempfile.TemporaryDirectory() as folder:
        # A WebM and an Ogg file, as COUGHVID's are, made here and decoded.
        for name in ('a.webm', 'a.ogg'):
            path = os.path.join(folder, name)
            with av.open(path, 'w') as container:
                stream = container.add_stream('libopus', rate=RATE)
                stream.layout = 'mono'
                tone = (np.sin(np.arange(RATE) * 2 * np.pi * 440 / RATE) * 0.3).astype('float32')
                for at in range(0, RATE, 960):
                    frame = av.AudioFrame.from_ndarray(tone[at:at + 960][None], 'flt', 'mono')
                    frame.sample_rate, frame.pts = RATE, at
                    container.mux(stream.encode(frame))
                container.mux(stream.encode(None))
            got = decode(path)
            assert abs(len(got) - RATE) < 2000 and 0.25 < np.abs(got).max() < 0.4, name
        check([{'kind': 'speech', 'id': '1', 'file': 'x/1'}],
              [{'kind': 'speech', 'id': '2', 'file': 'x/2'}])
        for bad in (
            ([{'kind': 'speech', 'id': '1', 'file': 'x'}], [{'kind': 'speech', 'id': '1',
                                                             'file': 'y'}]),
            ([{'kind': 'cough', 'id': 'c', 'file': 'x/esc50/c'}], []),
        ):
            try:
                check(*bad)
            except SystemExit:
                continue
            raise AssertionError('a bad split was taken')
    print('prepare.py: decodes WebM and Ogg, and refuses doubled speakers and final files')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data')
    parser.add_argument('--final', action='store_true')
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    data = os.path.abspath(args.data)
    if args.final:
        clips = os.path.join(data, 'extracted', 'esc50')
        folder = os.path.join(data, 'decoded', 'esc50')
        os.makedirs(folder, exist_ok=True)
        final = []
        for name in sorted(os.listdir(clips)):
            if not name.endswith('-24.wav'):
                continue
            out = os.path.join(folder, name[:-4] + '.f32')
            keep(decode(os.path.join(clips, name)), out)
            final.append({'split': 'final', 'kind': 'cough', 'id': name, 'file': out})
        final += speech(data, 'dev-clean-2', lambda speaker: 'final')
        check(read(data, 'learn.json'), read(data, 'tune.json'), final)
        write(data, 'final.json', final)
        return None
    items = coughvid(data) + speech(data, 'train-clean-5', bucket)
    learn = [i for i in items if i['split'] == 'learn']
    tune = [i for i in items if i['split'] == 'tune']
    check(learn, tune)
    write(data, 'learn.json', learn)
    write(data, 'tune.json', tune)
    print('learn', len(learn), 'tune', len(tune))
    return None


if __name__ == '__main__':
    main()
