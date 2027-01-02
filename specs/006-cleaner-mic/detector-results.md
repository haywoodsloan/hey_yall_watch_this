# Cough muting: the final test

**Misses the bar: the switch is left out.** Run 2026-12-29, once.

| Measure | Data | Result | Bar |
| --- | --- | --- | --- |
| Coughs caught | ESC-50 cough clips | 34 of 40 | 7 of 10 |
| False mutes per 10 minutes | dev-clean-2 | 2.86 | 1.0 |
| False mutes per 10 minutes | dev-clean-2, changed | 3.75 | 1.0 |

- As recorded: coughs caught 34 of 40 (85.0%); false mutes per 10 min: speech 2.86 (35 in 7355 s), changed 3.75 (46); leak median 0.05 s, 95th 0.47 s; energy sent 26.5%.
- 12 dB quieter: coughs caught 22 of 40 (55.0%); false mutes per 10 min: speech 0.00 (0 in 7355 s), changed 0.41 (5); leak median 0.11 s, 95th 1.06 s; energy sent 39.2%.
- Speech: 26 speakers.

| File | SHA-256 |
| --- | --- |
| cough.worklet.js | b61c730dbf87bd14d9dfbc515a6621fdc338e1f6d4f70918728541672f1542b0 |
| cough.bin | baf326f9d98bf262e29f72069c8dceafe781a6dc88b26399fea8976928fb4e2e |

## What this means

The detector hears coughs well enough, but it also silences ordinary speech about three times
as often as the bar allows. So the page has no cough switch, and nothing on it claims to mute
coughs or sneezes. Cough muting was never tried for sneezes: there's no data for them.

Tuning promised more than the final test gave: 0.47 false mutes per 10 minutes on tuning
speech, against 2.86 on `dev-clean-2`. The likely reason is that the tuning speech was small,
about an hour from 6 `train-clean-5` speakers. That's a guess that wasn't tested.

A new attempt needs speech and coughs that no final test has used, and much more speech to
tune on.

## Tuning figures

| Measure | Result |
| --- | --- |
| Coughs caught | 1437 of 1500 (95.8%); 12 dB quieter, 1355 (90.3%) |
| False mutes per 10 minutes | 0.47 (3 in 3807 s); changed speech, 0.32 |
| Leak | Median 0.02 s, 95th percentile 0.24 s |
| Cough energy sent | 8.2% |
| COUGHVID recordings with no cough that were never muted | 77 of 500 |
| Muting times | Starts at a score of 0.946, ends under 0.19 for 0.2 s |

## The detector and its data

- A network of 8,641 figures over 40 mel bands from 60 to 7000 Hz. 30 passes over 62 hours of
  pieces on the CPU, about 22 s a pass.
- Learning and tuning: [COUGHVID](https://zenodo.org/records/7024894) (CC BY 4.0), 8,500
  cough and 3,000 no-cough recordings between them,
  [Mini LibriSpeech](https://www.openslr.org/31/) `train-clean-5` (CC BY 4.0), the robot
  voice, and made sounds.
- Final test only: [ESC-50](https://github.com/karolpiczak/ESC-50) coughing clips (CC BY-NC),
  and `dev-clean-2`.
- VocalSound, the plan's data, couldn't be downloaded: its link was disabled.

The code is in `tools/cough/`. `cough.bin` isn't committed. It stays with the data, and
`train.py` makes it again. The hashes above are of the files at commit `c368a11`.
