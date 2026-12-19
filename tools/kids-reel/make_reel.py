#!/usr/bin/env python3
"""Kids reel finisher (Tavi & Mallow).

Turns the animated clips of a reel into one finished 9:16 video per
language: big words on screen, voice, a home-made music bed (ukulele +
marimba/xylophone/glockenspiel, made here so we own it), claps, plops,
Mallow's bell, the held "your turn" pause, the tick, and a last frame that
fades into the first so the reel loops.

A reel is a list of "beats" (see any reel-XX-*.json). Each beat takes a
piece of a clip (or a held frame for the pause), says one or more voice
lines, shows words and plays small sounds. The beat lasts as long as its
picture, or longer if the voice needs it; the whole reel stays at 15 s or
less (the quiet pause shrinks first, then the voice speeds up a little).

Usage:
  python3 tools/kids-reel/make_reel.py tools/kids-reel/reel-02-say-ball.json [lang ...]
  python3 tools/kids-reel/make_reel.py SPEC --plan [lang ...]
      (timing only: how long each beat and the whole reel will be)
  python3 tools/kids-reel/make_reel.py SPEC --stand-in --out DIR [lang ...]
      (--stand-in uses Reel 1's garden clips in place of clips not made yet,
       to check words, timing and sound before spending credits)

Needs ffmpeg, numpy and Pillow (with raqm, for Hindi and Arabic). Voice files
come from tools/kids-reel/voice/<voiceDir>/<lang>_<line>.mp3, and shared ones
(Mallow's "Moo-hoo!") from tools/kids-reel/voice/shared/ (free Microsoft Edge
voices). Shared language settings live in tools/kids-reel/languages.json.
"""
import json
import os
import subprocess
import sys
import tempfile
import wave

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
HERE = os.path.dirname(os.path.abspath(__file__))
W, H, FPS, SR = 1080, 1920, 30, 44100
MAX_LEN = 15.0
LOOP_FADE = 0.35
SYMBOL_FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
NAVY = '#1B2A49'
STAND_IN = {
    'clip1': 'backups/characters/reel-01-big-or-small/garden-clip1-big-small.mp4',
    'clip2': 'backups/characters/reel-01-big-or-small/garden-clip2-your-turn.mp4',
    'startFrame': 'backups/characters/reel-01-big-or-small/start-frame-garden.png',
}


def run(args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def probe_duration(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                         check=True, capture_output=True, text=True).stdout
    return float(out.strip())


# ---------- spec ----------

def load_spec(path):
    with open(path, encoding='utf-8') as fh:
        spec = json.load(fh)
    with open(os.path.join(HERE, 'languages.json'), encoding='utf-8') as fh:
        shared = json.load(fh)
    langs = {}
    for code, own in spec['languages'].items():
        merged = dict(shared['languages'].get(code, {}))
        merged.update(own)
        langs[code] = merged
    spec['languages'] = langs
    spec.setdefault('points', {})
    spec['points'].setdefault('top', [W // 2, 330])
    spec['points'].setdefault('q', [W // 2, 630])
    return spec


def voice_file(spec, lang, key):
    """'mallow:moohoo' is a shared line (same in every language); anything
    else is <voiceDir>/<lang>_<key>.mp3."""
    if key.startswith('mallow:'):
        return os.path.join(HERE, 'voice', 'shared', f"mallow_{key.split(':', 1)[1]}.mp3")
    return os.path.join(HERE, 'voice', spec['voiceDir'], f'{lang}_{key}.mp3')


# ---------- voice ----------

def trimmed_voice(src, dst, tempo=1.0):
    """Cut the silence the voice service leaves at both ends; optionally speed up a little."""
    trim = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.03,areverse,' \
           'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse'
    filt = trim + (f',atempo={tempo:.3f}' if abs(tempo - 1) > 0.01 else '')
    run(['ffmpeg', '-y', '-i', src, '-af', filt, '-ar', str(SR), '-ac', '1', dst])
    return probe_duration(dst)


# ---------- timing ----------

def beat_need(beat, vlen, moo_len):
    says = beat.get('say', [])
    if not says:
        return 0.0
    gap = beat.get('gap', 0.12)
    need = beat.get('voiceAt', 0.15) + sum(vlen[s] for s in says) + gap * (len(says) - 1) + beat.get('padAfter', 0.3)
    if beat.get('praise'):
        need += 0.05 + moo_len + 0.2
    return need


def plan_timing(spec, vlen, moo_len):
    beats = spec['beats']
    lengths = []
    for b in beats:
        base = b['length'] if 'length' in b else b['to'] - b['from']
        lengths.append(base if b.get('pause') else max(base, beat_need(b, vlen, moo_len)))
    over = sum(lengths) - MAX_LEN
    if over > 0:
        # Shorten the quiet pause first, but never below its minimum (2 s).
        for i, b in enumerate(beats):
            if b.get('pause') and over > 0:
                cut = min(over, lengths[i] - b.get('minLength', lengths[i]))
                lengths[i] -= cut
                over -= cut
    starts, t = [], 0.0
    for ln in lengths:
        starts.append(t)
        t += ln
    return starts, lengths, t


def voice_times(beat, start, vlen):
    """When each of the beat's voice lines starts."""
    times, t = [], start + beat.get('voiceAt', 0.15)
    for s in beat.get('say', []):
        times.append(t)
        t += vlen[s] + beat.get('gap', 0.12)
    return times


# ---------- pictures ----------

def make_segment(clip, beat, length, out_path, stand_in=False):
    scale = f'scale={W + 8}:{H + 8}:flags=lanczos,crop={W}:{H},fps={FPS},setsar=1'
    dur = probe_duration(clip) if stand_in else None
    if 'freezeAt' in beat:
        at = beat['freezeAt'] if dur is None else min(beat['freezeAt'], dur - 0.2)
        # Held "your turn" frame: one still picture with a very slow push in.
        frames = int(round(length * FPS))
        vf = (f'{scale},trim=end_frame=1,loop=loop={frames}:size=1:start=0,'
              f"zoompan=z='1+0.025*on/{frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={W}x{H}:fps={FPS},"
              f'trim=duration={length:.3f},setpts=PTS-STARTPTS')
        run(['ffmpeg', '-y', '-ss', f'{at:.3f}', '-i', clip, '-vf', vf, '-an',
             '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', out_path])
        return
    start, end = beat['from'], beat['to']
    if dur is not None:
        start = min(start, max(0.0, dur - 1.0))
        end = min(max(end, start + 0.5), dur)
    span = end - start
    pad = max(0.0, length - span)
    vf = f'{scale},tpad=stop_mode=clone:stop_duration={pad:.3f},trim=duration={length:.3f},setpts=PTS-STARTPTS'
    run(['ffmpeg', '-y', '-ss', f'{start:.3f}', '-t', f'{span:.3f}', '-i', clip, '-vf', vf, '-an',
         '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', out_path])


def fit_size(text, font_path, want, max_w):
    font = ImageFont.truetype(font_path, want, layout_engine=ImageFont.Layout.RAQM)
    width = font.getlength(text)
    return want if width <= max_w else max(48, int(want * max_w / width))


def word_png(text, font_path, size, path, fill='#FFFFFF', stroke=NAVY):
    """Draw one word as a see-through picture. Pillow with raqm shapes Hindi and
    Arabic correctly (ffmpeg's own text drawing shows Baloo Bhaijaan as boxes)."""
    font = ImageFont.truetype(font_path, size, layout_engine=ImageFont.Layout.RAQM)
    bw = max(6, int(size * 0.075))
    shadow = max(4, bw // 2)
    left, top, right, bottom = font.getbbox(text, stroke_width=bw)
    pad = bw + shadow + 4
    img = Image.new('RGBA', (right - left + 2 * pad, bottom - top + 2 * pad + shadow), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    org = (pad - left, pad - top)
    draw.text((org[0], org[1] + shadow), text, font=font, fill=(27, 42, 73, 90), stroke_width=bw, stroke_fill=(27, 42, 73, 90))
    draw.text(org, text, font=font, fill=fill, stroke_width=bw, stroke_fill=stroke)
    img.save(path)
    return img.size


# ---------- sound (made here, owned by us) ----------

def note_hz(name):
    names = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
    semis = names[name[0]] + (1 if '#' in name else 0) - (1 if name[1:2] == 'b' else 0)
    octave = int(name[-1])
    return 440.0 * 2 ** ((semis + 12 * (octave - 4) - 9) / 12)


def pluck(freq, dur, rng):
    """Karplus-Strong string: a soft ukulele pluck."""
    n = int(SR * dur)
    period = max(2, int(SR / freq))
    buf = rng.uniform(-1, 1, period)
    out = np.zeros(n)
    for i in range(n):
        out[i] = buf[i % period]
        buf[i % period] = 0.996 * 0.5 * (buf[i % period] + buf[(i + 1) % period])
    return out * 0.6


def marimba(freq, dur):
    t = np.arange(int(SR * dur)) / SR
    tone = np.sin(2 * np.pi * freq * t) + 0.25 * np.sin(2 * np.pi * freq * 4 * t) * np.exp(-t * 30)
    return tone * np.exp(-t * 7) * np.minimum(1, t / 0.004)


def xylophone(freq, dur):
    t = np.arange(int(SR * dur)) / SR
    tone = np.sin(2 * np.pi * freq * t) + 0.4 * np.sin(2 * np.pi * freq * 3 * t) * np.exp(-t * 18)
    return tone * np.exp(-t * 11) * np.minimum(1, t / 0.002)


def glock(freq, dur):
    t = np.arange(int(SR * dur)) / SR
    tone = np.sin(2 * np.pi * freq * t) + 0.3 * np.sin(2 * np.pi * freq * 2.76 * t) * np.exp(-t * 9)
    return tone * np.exp(-t * 4) * np.minimum(1, t / 0.002) * 0.7


LEADS = {'marimba': marimba, 'xylophone': xylophone, 'glock': glock}


def bell(freq, dur):
    t = np.arange(int(SR * dur)) / SR
    parts = [(1, 1.0, 2.2), (2.76, 0.45, 4), (5.4, 0.25, 7), (2.0, 0.3, 3)]
    tone = sum(a * np.sin(2 * np.pi * freq * m * t) * np.exp(-t * d) for m, a, d in parts)
    return tone * np.minimum(1, t / 0.002) * 0.6


def clap(rng):
    n = int(SR * 0.18)
    t = np.arange(n) / SR
    noise = rng.uniform(-1, 1, n)
    env = np.zeros(n)
    for off in (0.0, 0.011, 0.022):
        env += np.where(t >= off, np.exp(-(t - off) * 55), 0)
    sig = noise * env
    # crude band-pass: difference of two moving averages
    lo = np.convolve(sig, np.ones(4) / 4, 'same')
    hi = np.convolve(sig, np.ones(24) / 24, 'same')
    return (lo - hi) * 0.9


def plop():
    """A soft wooden 'plop' for things dropping into a basket or box."""
    t = np.arange(int(SR * 0.22)) / SR
    freq = 520 * np.exp(-t * 9) + 140
    phase = 2 * np.pi * np.cumsum(freq) / SR
    return np.sin(phase) * np.exp(-t * 22) * np.minimum(1, t / 0.002)


def sparkle():
    """Three quick high glockenspiel notes: a 'ta-da' for a shine or a surprise."""
    out = np.zeros(int(SR * 0.9))
    for k, nm in enumerate(('E6', 'G6', 'C7')):
        sig = glock(note_hz(nm), 0.6)
        i = int(k * 0.09 * SR)
        out[i:i + len(sig)] += sig[: len(out) - i] * 0.6
    return out


def place(track, sig, at, gain=1.0):
    i = int(at * SR)
    if i >= len(track) or i < 0:
        return
    j = min(len(track), i + len(sig))
    track[i:j] += sig[: j - i] * gain


CHORDS = {
    'C': ['G4', 'C4', 'E4', 'A4'], 'G': ['G4', 'D4', 'G4', 'B4'], 'Am': ['A4', 'C4', 'E4', 'A4'],
    'F': ['A4', 'C4', 'F4', 'A4'], 'Dm': ['A4', 'D4', 'F4', 'A4'], 'Em': ['G4', 'E4', 'G4', 'B4'],
    'D': ['A4', 'D4', 'F#4', 'A4'], 'Bb': ['Bb4', 'D4', 'F4', 'Bb4'],
}


def make_music(spec, total, pauses, out_path):
    m = spec.get('music', {})
    bpm = m.get('bpm', 95)
    chords = [CHORDS[c] for c in m.get('chords', ['C', 'G', 'Am', 'F'])]
    melody = m.get('melody', ['E5', 'G5', 'A5', 'G5', 'E5', 'D5', 'C5', 'D5', 'E5', 'G5', 'E5', 'C5'])
    lead = LEADS[m.get('lead', 'marimba')]
    rng = np.random.default_rng(m.get('seed', 7))
    music = np.zeros(int(SR * (total + 0.5)))
    beat = 60 / bpm
    b, t = 0, 0.0
    while t < total:
        in_pause = any(p0 - 0.05 <= t < p1 for p0, p1 in pauses)
        if not in_pause and t >= 0.5:
            chord = chords[(b // 4) % len(chords)]
            strum = [1.0, 0.55, 0.8, 0.55][b % 4]
            for k, nm in enumerate(chord):
                place(music, pluck(note_hz(nm), beat * 1.6, rng), t + k * 0.012, 0.22 * strum)
            if b % 2 == 0:
                place(music, lead(note_hz(melody[(b // 2) % len(melody)]), beat * 1.5), t, 0.16)
        b += 1
        t = b * beat
    # Soft held chord under each pause, so the quiet feels calm, not broken.
    for p0, p1 in pauses:
        n = int(SR * (p1 - p0))
        tt = np.arange(n) / SR
        pad = sum(np.sin(2 * np.pi * note_hz(nm) * tt) for nm in ('C4', 'E4', 'G4')) / 3
        env = np.minimum(1, tt / 0.4) * np.minimum(1, (p1 - p0 - tt) / 0.4)
        place(music, pad * env, p0, 0.10)
    write_wav(out_path, music)


def write_wav(path, sig):
    peak = max(1e-9, float(np.max(np.abs(sig))))
    data = (sig / peak * 0.8 * 32767).astype(np.int16)
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())


# ---------- one language ----------

def render_language(spec, lang, out_dir, stand_in=False, plan_only=False):
    L = spec['languages'][lang]
    font = os.path.join(HERE, 'fonts', L['font'])
    beats = spec['beats']
    clips = dict(spec['clips'])
    if stand_in:
        names = sorted(k for k in clips if k != 'startFrame')
        for n, k in enumerate(names):
            clips[k] = STAND_IN['clip1' if n % 2 == 0 else 'clip2']
        clips['startFrame'] = STAND_IN['startFrame']
    with tempfile.TemporaryDirectory() as work:
        # Voice: trim, then speed up gently (max 20%) if the reel would run past 15 s.
        keys = sorted({s for b in beats for s in b.get('say', [])})
        moo_key = spec.get('praiseVoice', 'mallow:moohoo')
        tempo = 1.0
        while True:
            vlen = {}
            for k in keys:
                src = voice_file(spec, lang, k)
                vlen[k] = trimmed_voice(src, os.path.join(work, f"v_{k.replace(':', '_')}.wav"),
                                        1.0 if k.startswith('mallow:') else tempo)
            moo_len = trimmed_voice(voice_file(spec, lang, moo_key), os.path.join(work, 'v_moo.wav'), 1.0)
            starts, lengths, total = plan_timing(spec, vlen, moo_len)
            if total <= MAX_LEN + 0.01 or tempo >= 1.2:
                break
            tempo = min(1.2, tempo + 0.05)
        if total > MAX_LEN + 0.01:
            print(f'  WARNING {lang}: {total:.2f}s is over {MAX_LEN:.0f}s even at voice speed x{tempo:.2f}; shorten a line')
        if plan_only:
            parts = ' '.join(f"{b['seg']}={ln:.1f}" for b, ln in zip(beats, lengths))
            return parts, total, tempo
        seg_end = {b['seg']: starts[i] + lengths[i] for i, b in enumerate(beats)}
        end = total - LOOP_FADE

        # Pictures.
        seg_files = []
        for i, b in enumerate(beats):
            f = os.path.join(work, f'seg_{i}.mp4')
            make_segment(os.path.join(ROOT, clips[b['clip']]), b, lengths[i], f, stand_in)
            seg_files.append(f)
        listing = os.path.join(work, 'list.txt')
        with open(listing, 'w') as fh:
            fh.writelines(f"file '{f}'\n" for f in seg_files)
        joined = os.path.join(work, 'joined.mp4')
        run(['ffmpeg', '-y', '-f', 'concat', '-safe', '0', '-i', listing, '-c', 'copy', joined])

        # Voice, words and small sounds, beat by beat.
        rng = np.random.default_rng(11)
        sfx = np.zeros(int(SR * (total + 0.5)))
        place(sfx, marimba(note_hz('G4'), 0.6), 0.0, 0.5)   # Tavi's intro: G then high C
        place(sfx, marimba(note_hz('C5'), 0.8), 0.22, 0.5)
        voice_at, overlays, boxes, pauses = [], [], {}, []
        for i, b in enumerate(beats):
            st, ln = starts[i], lengths[i]
            if b.get('pause'):
                pauses.append((st, st + ln))
            vt = voice_times(b, st, vlen)
            for s, at in zip(b.get('say', []), vt):
                voice_at.append((s, at))
            if b.get('clapOnSay'):
                for at in vt[b.get('clapFrom', 0):]:
                    place(sfx, clap(rng), at + 0.05, 0.55)
            for fx in b.get('sfx', []):
                at = vt[fx['say']] + fx.get('delay', 0.05) if 'say' in fx else st + fx.get('at', 0.0)
                sig = {'clap': lambda: clap(rng), 'plop': plop, 'sparkle': sparkle}[fx['type']]()
                place(sfx, sig, at, fx.get('gain', 0.55))
            if b.get('praise'):
                # Mallow's bell, E then C, as the answer is confirmed; then "Moo-hoo!"
                place(sfx, bell(note_hz('E6'), 1.4), st, 0.35)
                place(sfx, bell(note_hz('C6'), 1.6), st + 0.32, 0.35)
                last = b['say'][-1]
                moo_at = vt[-1] + vlen[last] + 0.05
                voice_at.append(('__moo__', moo_at))
                place(sfx, bell(note_hz('E6'), 0.8), moo_at, 0.15)
            for wd in b.get('words', []):
                if 'key' in wd:
                    text = L['screen'][wd['key']]
                else:
                    text = wd['text']
                fpath = SYMBOL_FONT if wd.get('font') == 'symbol' else font
                size = fit_size(text, fpath, wd.get('size', 200), wd.get('maxW', 980))
                png = os.path.join(work, f'word_{len(overlays)}.png')
                ww, wh = word_png(text, fpath, size, png, wd.get('fill', '#FFFFFF'), wd.get('stroke', NAVY))
                s0 = vt[wd['withSay']] if 'withSay' in wd else st + wd.get('delay', 0.0)
                until = wd.get('until')
                s1 = end if until == 'end' else seg_end[until] if until else st + ln
                rtl = L.get('rtl', False)
                if 'nextTo' in wd:
                    # After the named word in reading order: to its right, or to its left in
                    # right-to-left languages; under it when there is no room.
                    ox, oy, ow, oh = boxes[wd['nextTo']]
                    # Word images carry see-through edges for the outline, so they may overlap a little.
                    cx = ox + 30 - ww // 2 if rtl else ox + ow - 30 + ww // 2
                    cy = oy + oh // 2 + wd.get('dy', 0)
                    if cx - ww // 2 < 0 or cx + ww // 2 > W:
                        cx, cy = ox + ow // 2, oy + oh + wh // 2
                else:
                    # 'row' words (a counted row of numbers) read right to left in rtl languages.
                    dx = wd.get('dx', 0) * (-1 if rtl and wd.get('row') else 1)
                    px, py = spec['points'][wd.get('at', 'top')]
                    cx, cy = px + dx, py + wd.get('dy', 0)
                x = int(min(max(cx - ww // 2, 10), W - ww - 10))
                y = int(cy - wh // 2)
                if 'name' in wd:
                    boxes[wd['name']] = (x, y, ww, wh)
                overlays.append((png, x, y, s0, min(s1, end)))

        # Sound files.
        music = os.path.join(work, 'music.wav')
        sfx_path = os.path.join(work, 'sfx.wav')
        make_music(spec, total, pauses, music)
        write_wav(sfx_path, sfx)
        inputs = ['-i', joined, '-loop', '1', '-t', f'{total:.3f}', '-i', os.path.join(ROOT, clips['startFrame']),
                  '-i', music, '-i', sfx_path]
        chains, amix_in, idx = [], [], 4
        for n, (k, at) in enumerate(voice_at):
            wav = os.path.join(work, 'v_moo.wav' if k == '__moo__' else f"v_{k.replace(':', '_')}.wav")
            inputs += ['-i', wav]
            vol = 1.3 if k == '__moo__' or k.startswith('mallow:') else 1.6
            chains.append(f'[{idx}:a]adelay={int(at * 1000)}:all=1,volume={vol}[a{n}]')
            amix_in.append(f'[a{n}]')
            idx += 1
        chains.append('[2:a]volume=0.30[amus]')
        chains.append('[3:a]volume=0.55[asfx]')
        audio_graph = ';'.join(chains) + ';' + ''.join(amix_in + ['[amus]', '[asfx]']) + \
            f'amix=inputs={len(amix_in) + 2}:normalize=0,atrim=duration={total:.3f},' \
            'loudnorm=I=-14:TP=-1.5:LRA=11,aresample=44100[a]'

        # Pictures graph: each word fades in and out at its moment; the last
        # moment fades into the very first frame, so the replay is seamless.
        vchain, last = [], '0:v'
        for n, (png, x, y, s0, s1) in enumerate(overlays):
            inputs += ['-loop', '1', '-t', f'{total:.3f}', '-i', png]
            vchain.append(f'[{idx}:v]format=rgba,fade=t=in:st={s0:.3f}:d=0.12:alpha=1,'
                          f'fade=t=out:st={max(s0, s1 - 0.12):.3f}:d=0.12:alpha=1[w{n}]')
            vchain.append(f"[{last}][w{n}]overlay={x}:{y}:enable='between(t,{s0:.3f},{s1:.3f})'[o{n}]")
            last = f'o{n}'
            idx += 1
        vchain.append(f'[1:v]scale={W + 8}:{H + 8}:flags=lanczos,crop={W}:{H},format=rgba,'
                      f'fade=t=in:st={end:.3f}:d=0.3:alpha=1[first]')
        vchain.append(f"[{last}][first]overlay=0:0:enable='gte(t,{end:.3f})',format=yuv420p[v]")
        graph = ';'.join(vchain)

        os.makedirs(out_dir, exist_ok=True)
        out = os.path.join(out_dir, f"{spec['id']}-{lang}.mp4")
        run(['ffmpeg', '-y', *inputs, '-filter_complex', graph + ';' + audio_graph,
             '-map', '[v]', '-map', '[a]', '-t', f'{total:.3f}', '-r', str(FPS),
             '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p',
             '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out])
        return out, total, tempo


def main():
    args = sys.argv[1:]
    stand_in = '--stand-in' in args
    out_override = None
    if '--out' in args:
        out_override = args[args.index('--out') + 1]
        del args[args.index('--out'):args.index('--out') + 2]
    plan_only = '--plan' in args
    args = [a for a in args if a not in ('--stand-in', '--plan')]
    spec = load_spec(args[0])
    langs = args[1:] or list(spec['languages'])
    out_dir = out_override or os.path.join(ROOT, spec['outDir'])
    for lang in langs:
        try:
            out, total, tempo = render_language(spec, lang, out_dir, stand_in, plan_only)
            if plan_only:
                print(f'{lang}: {total:5.2f}s  voice x{tempo:.2f}  {out}')
                continue
        except subprocess.CalledProcessError as err:
            print(f'{lang}: FAILED\n{err.stderr.decode(errors="replace")[-2500:]}')
            raise
        print(f'{lang}: {os.path.relpath(out, ROOT)}  {total:.2f}s  voice speed x{tempo:.2f}')


if __name__ == '__main__':
    main()
