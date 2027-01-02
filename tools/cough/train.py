"""Learns the detector's figures from features.mjs's tables, on the CPU, and writes cough.bin.
Seeded, and it carries on from its last finished pass where it was stopped.

usage: train.py --data DIR --out cough.bin [--passes 30]
"""

import argparse
import json
import os
import struct
import time

import numpy as np
import torch
from torch import nn

BANDS, WIDE, DILATIONS = 40, 32, (1, 2, 4, 8)
# Frames in a piece learned from at once, the frames at a piece's start whose past is missing,
# and pieces in a step.
LONG, SETTLE, BATCH = 300, 32, 64
MEL = {'bands': BANDS, 'low': 60, 'high': 7000, 'window': 0.025, 'step': 0.01}


class Causal(nn.Conv1d):
    def forward(self, x):
        pad = (self.kernel_size[0] - 1) * self.dilation[0]
        return super().forward(nn.functional.pad(x, (pad, 0)))


class Net(nn.Module):
    """The network of web/js/engine/cough.worklet.js."""

    def __init__(self):
        super().__init__()
        self.first = Causal(BANDS, WIDE, 3)
        self.deep = nn.ModuleList(Causal(WIDE, WIDE, 3, groups=WIDE, dilation=d) for d in DILATIONS)
        self.point = nn.ModuleList(nn.Conv1d(WIDE, WIDE, 1) for _ in DILATIONS)
        self.out = nn.Conv1d(WIDE, 1, 1)

    def forward(self, x):
        hidden = torch.relu(self.first(x))
        for deep, point in zip(self.deep, self.point):
            hidden = hidden + torch.relu(point(deep(hidden)))
        return self.out(hidden)[:, 0]


def load(folder, name):
    figures = np.fromfile(os.path.join(folder, name + '.f32'), '<f4').reshape(-1, BANDS)
    labels = np.fromfile(os.path.join(folder, name + '.lab'), np.uint8)
    with open(os.path.join(folder, name + '.json')) as file:
        pieces = json.load(file)
    return figures, labels, pieces


def figures_of(net, mean, std, path):
    header = json.dumps({'mel': MEL, 'bands': BANDS, 'channels': WIDE,
                         'dilations': list(DILATIONS)}).encode('ascii')
    header += b' ' * (-len(header) % 4)
    tensors = [mean, std, net.first.weight, net.first.bias]
    for deep, point in zip(net.deep, net.point):
        tensors += [deep.weight, deep.bias, point.weight, point.bias]
    tensors += [net.out.weight, net.out.bias]
    with open(path + '.part', 'wb') as file:
        file.write(struct.pack('<I', len(header)) + header)
        for each in tensors:
            array = each.detach().numpy() if isinstance(each, torch.Tensor) else each
            file.write(np.ascontiguousarray(array, '<f4').tobytes())
    os.replace(path + '.part', path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--passes', type=int, default=30)
    args = parser.parse_args()
    folder = os.path.join(os.path.abspath(args.data), 'features')
    torch.manual_seed(1)
    torch.set_num_threads(8)
    figures, labels, pieces = load(folder, 'learn')
    mean = figures.mean(0)
    std = figures.std(0) + 1e-3
    check_figures, check_labels, check_pieces = load(folder, 'check')

    def table(figures, labels):
        # A last row of nothing, ignored, stands for what is past a piece's end.
        x = np.concatenate([(figures - mean) / std, np.zeros((1, BANDS), np.float32)])
        y = np.concatenate([labels, [2]]).astype(np.uint8)
        return torch.from_numpy(x.astype(np.float32)), torch.from_numpy(y)

    x, y = table(figures, labels)
    cx, cy = table(check_figures, check_labels)
    lengths = np.array([p['frames'] for p in pieces])
    starts = np.concatenate([[0], np.cumsum(lengths)[:-1]])
    cough = np.array([p['cough'] for p in pieces])
    # Half of what is learned from holds a cough.
    weight = np.where(cough, lengths / lengths[cough].sum(), lengths / lengths[~cough].sum()) / 2
    steps = int(lengths.sum()) // (LONG * BATCH)
    print(f'{len(pieces)} pieces, {lengths.sum() / 360000:.1f} h, {steps} steps a pass', flush=True)

    net = Net()
    print('figures', sum(p.numel() for p in net.parameters()), flush=True)
    optimizer = torch.optim.AdamW(net.parameters(), lr=6e-3, weight_decay=0.01)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, args.passes)
    saved = os.path.join(folder, 'checkpoint.pt')
    first = 0
    if os.path.exists(saved):
        state = torch.load(saved, weights_only=True)
        net.load_state_dict(state['net'])
        optimizer.load_state_dict(state['optimizer'])
        schedule.load_state_dict(state['schedule'])
        first = state['passes']
    loss_of = nn.BCEWithLogitsLoss(reduction='sum')
    offsets = np.arange(LONG)

    def check():
        total, count, at = 0.0, 0, 0
        with torch.no_grad():
            for piece in check_pieces:
                n = piece['frames']
                score = net(cx[at:at + n].T[None])[0]
                mask = cy[at:at + n] != 2
                total += loss_of(score[mask], cy[at:at + n][mask].float()).item()
                count += int(mask.sum())
                at += n
        return total / count

    for number in range(first, args.passes):
        began = time.time()
        random = np.random.default_rng(100 + number)
        total = 0.0
        for _ in range(steps):
            chosen = random.choice(len(pieces), BATCH, p=weight)
            spare = np.maximum(lengths[chosen] - LONG, 0)
            # A quarter from the piece's own start, as a detector starting fresh hears it.
            into = (random.random(BATCH) * (spare + 1)).astype(np.int64)
            into[random.random(BATCH) < 0.25] = 0
            index = into[:, None] + offsets
            past = index >= lengths[chosen][:, None]
            index = np.where(past, len(x) - 1, index + starts[chosen][:, None])
            index = torch.from_numpy(index)
            score = net(x[index].transpose(1, 2))
            wanted = y[index]
            mask = wanted != 2
            mask[torch.from_numpy(into > 0), :SETTLE] = False
            loss = loss_of(score[mask], wanted[mask].float()) / mask.sum()
            optimizer.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 5)
            optimizer.step()
            total += loss.item()
        schedule.step()
        torch.save({'net': net.state_dict(), 'optimizer': optimizer.state_dict(),
                    'schedule': schedule.state_dict(), 'passes': number + 1}, saved + '.part')
        os.replace(saved + '.part', saved)
        figures_of(net, mean, std, args.out)
        print(f'pass {number + 1}: loss {total / steps:.4f}, check {check():.4f}, '
              f'{time.time() - began:.1f} s', flush=True)


if __name__ == '__main__':
    main()
