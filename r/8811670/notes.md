# 8811670: keep 50 ms after the speech instead of cutting the tail to nothing

The optional change from the bf40662 gate. A soft final consonant can sit below the -45 dBFS threshold,
so cutting the tail flat could clip it. trimSilence() now keeps 0.05 s after the last loud sample
(AUDIO_LIMITS.silence.keepTailSec 0 -> 0.05); the engine's own trailing silence is still cut, so the
scene tail is still the 0.35 s pad.

Proved: the shaped-WAV test now expects trimmedTailSec 0.35 (of the 0.4 s the fixture carried) and a
1.07 s WAV (1 s tone + 20 ms pre-roll + 50 ms kept tail); audio suite 10/10 including the real render.

Not proven: 50 ms is a guess, not a measured optimum. It is one constant in AUDIO_LIMITS, to be tuned
once someone has listened - which is exactly the ear verdict still outstanding.
