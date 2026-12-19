#!/usr/bin/env python3
"""Kids reel finisher (Tavi & Mallow).

Turns the two animated clips of a reel into one finished 9:16 video per
language: big word on screen, voice, a home-made music bed (ukulele +
marimba, made here so we own it), claps, Mallow's bell, the held
"your turn" pause with a big "?", the tick, and a last frame that
matches the first so the reel loops.

Usage:
  python3 tools/kids-reel/make_reel.py tools/kids-reel/reel-01-big-or-small.json [lang ...]

Needs ffmpeg (with libharfbuzz + libfribidi for Hindi and Arabic), numpy
and Pillow. Voice files come from tools/kids-reel/voice/<reel>/ as
<lang>_<line>.mp3 (made with the free Microsoft Edge voices).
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
SEGMENTS = ['hook', 'big', 'small', 'both', 'turn', 'pause', 'praise']
MAX_LEN = 15.0


def run(args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def probe_duration(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path],
                         check=True, capture_output=True, text=True).stdout
    return float(out.strip())


# ---------- voice ----------

def trimmed_voice(src, dst, tempo=1.0):
    """Cut the silence the voice service leaves at both ends; optionally speed up a little."""
    trim = 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.03,areverse,' \
           'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse'
    filt = trim + (f',atempo={tempo:.3f}' if abs(tempo - 1) > 0.01 else '')
    run(['ffmpeg', '-y', '-i', src, '-af', filt, '-ar', str(SR), '-ac', '1', dst])
    return probe_duration(dst)


# ---------- timing ----------

def plan_timing(spec, voice_len, moohoo_len):
    """Each part lasts as long as its picture needs, or longer if the voice needs it.
    The pause always keeps its full length: it is the point of the method."""
    base = {}
    for part in spec['timeline']:
        base[part['seg']] = part.get('length', part.get('to', 0) - part.get('from', 0))
    need = {
        'hook': voice_len['hook'] + 0.25,
        'big': voice_len['big'] + 0.35,
        'small': voice_len['small'] + 0.35,
        'both': voice_len['both'] + 0.2,
        'turn': voice_len['turn'] + 0.1,
        'pause': base['pause'],
        'praise': voice_len['praise'] + 0.1 + moohoo_len + 0.2,
    }
    lengths = {s: max(base[s], need[s]) for s in SEGMENTS}
    over = sum(lengths.values()) - MAX_LEN
    if over > 0:
        # Shorten the quiet pause first, but never below its minimum (2 s).
        pause_min = min_pause(spec)
        lengths['pause'] = max(pause_min, lengths['pause'] - over)
    starts, t = {}, 0.0
    for s in SEGMENTS:
        starts[s] = t
        t += lengths[s]
    return starts, lengths, t


def min_pause(spec):
    for part in spec['timeline']:
        if part['seg'] == 'pause':
            return part.get('minLength', part['length'])
    return 2.0


# ---------- pictures ----------

def make_segment(spec, part, length, out_path):
    clip = os.path.join(ROOT, spec['clips'][part['clip']])
    scale = f'scale={W + 8}:{H + 8}:flags=lanczos,crop={W}:{H},fps={FPS},setsar=1'
    if 'freezeAt' in part:
        # Held "your turn" frame: one still picture with a very slow push in.
        frames = int(round(length * FPS))
        vf = (f'{scale},trim=end_frame=1,loop=loop={frames}:size=1:start=0,'
              f"zoompan=z='1+0.025*on/{frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={W}x{H}:fps={FPS},"
              f'trim=duration={length:.3f},setpts=PTS-STARTPTS')
        run(['ffmpeg', '-y', '-ss', f"{part['freezeAt']:.3f}", '-i', clip, '-vf', vf, '-an',
             '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', out_path])
        return
    span = part['to'] - part['from']
    pad = max(0.0, length - span)
    vf = f'{scale},tpad=stop_mode=clone:stop_duration={pad:.3f},trim=duration={length:.3f},setpts=PTS-STARTPTS'
    run(['ffmpeg', '-y', '-ss', f"{part['from']:.3f}", '-t', f'{span:.3f}', '-i', clip, '-vf', vf, '-an',
         '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', out_path])


def fit_size(text, font_path, want, max_w):
    font = ImageFont.truetype(font_path, want, layout_engine=ImageFont.Layout.RAQM)
    width = font.getlength(text)
    return want if width <= max_w else max(48, int(want * max_w / width))


def word_png(text, font_path, size, path, fill='#FFFFFF', stroke='#1B2A49'):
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
    semis = names[name[0]] + (1 if '#' in name else 0)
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


def place(track, sig, at, gain=1.0):
    i = int(at * SR)
    if i >= len(track):
        return
    j = min(len(track), i + len(sig))
    track[i:j] += sig[: j - i] * gain


def make_music(total, starts, lengths, out_path):
    rng = np.random.default_rng(7)
    music = np.zeros(int(SR * (total + 0.5)))
    beat = 60 / 95
    chords = [['G4', 'C4', 'E4', 'A4'], ['G4', 'D4', 'G4', 'B4'], ['A4', 'C4', 'E4', 'A4'], ['A4', 'C4', 'F4', 'A4']]
    melody = ['E5', 'G5', 'A5', 'G5', 'E5', 'D5', 'C5', 'D5', 'E5', 'G5', 'E5', 'C5']
    p0, p1 = starts['pause'], starts['pause'] + lengths['pause']
    b, t = 0, 0.0
    while t < total:
        in_pause = p0 - 0.05 <= t < p1
        if not in_pause and t >= 0.5:
            chord = chords[(b // 4) % 4]
            strum = [1.0, 0.55, 0.8, 0.55][b % 4]
            for k, nm in enumerate(chord):
                place(music, pluck(note_hz(nm), beat * 1.6, rng), t + k * 0.012, 0.22 * strum)
            if b % 2 == 0:
                place(music, marimba(note_hz(melody[(b // 2) % len(melody)]), beat * 1.5), t, 0.16)
        b += 1
        t = b * beat
    # Soft held chord under the pause, so the quiet feels calm, not broken.
    n = int(SR * lengths['pause'])
    tt = np.arange(n) / SR
    pad = sum(np.sin(2 * np.pi * note_hz(nm) * tt) for nm in ('C4', 'E4', 'G4')) / 3
    env = np.minimum(1, tt / 0.4) * np.minimum(1, (lengths['pause'] - tt) / 0.4)
    place(music, pad * env, p0, 0.10)
    write_wav(out_path, music)


def make_sfx(starts, lengths, total, moohoo_at, out_path):
    rng = np.random.default_rng(11)
    sfx = np.zeros(int(SR * (total + 0.5)))
    # Tavi's intro: marimba G then high C.
    place(sfx, marimba(note_hz('G4'), 0.6), 0.0, 0.5)
    place(sfx, marimba(note_hz('C5'), 0.8), 0.22, 0.5)
    # Claps on the teaching words.
    for at in (starts['big'] + 0.15, starts['small'] + 0.15, starts['both'] + 0.1, starts['both'] + lengths['both'] * 0.6):
        place(sfx, clap(rng), at, 0.55)
    # Mallow's bell, E then C, as the answer is confirmed.
    place(sfx, bell(note_hz('E6'), 1.4), starts['praise'], 0.35)
    place(sfx, bell(note_hz('C6'), 1.6), starts['praise'] + 0.32, 0.35)
    place(sfx, bell(note_hz('E6'), 0.8), moohoo_at, 0.15)
    write_wav(out_path, sfx)


def write_wav(path, sig):
    peak = max(1e-9, float(np.max(np.abs(sig))))
    data = (sig / peak * 0.8 * 32767).astype(np.int16)
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())


# ---------- one language ----------

def render_language(spec, lang, out_dir):
    L = spec['languages'][lang]
    font = os.path.join(HERE, 'fonts', L['font'])
    tick_font = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
    voice_dir = os.path.join(HERE, 'voice', spec['voiceDir'])
    lay = spec['layout']
    with tempfile.TemporaryDirectory() as work:
        # Voice: trim, then speed up gently (max 20%) if the reel would run past 15 s.
        raw = {k: os.path.join(voice_dir, f'{lang}_{k}.mp3') for k in L['say']}
        moo_src = os.path.join(voice_dir, 'mallow_moohoo.mp3')
        tempo = 1.0
        while True:
            vlen = {k: trimmed_voice(raw[k], os.path.join(work, f'v_{k}.wav'), tempo) for k in raw}
            moo_len = trimmed_voice(moo_src, os.path.join(work, 'v_moo.wav'), 1.0)
            starts, lengths, total = plan_timing(spec, vlen, moo_len)
            if total <= MAX_LEN + 0.01 or tempo >= 1.2:
                break
            tempo = min(1.2, tempo + 0.05)

        # Pictures.
        parts = {p['seg']: p for p in spec['timeline']}
        seg_files = []
        for s in SEGMENTS:
            f = os.path.join(work, f'seg_{s}.mp4')
            make_segment(spec, parts[s], lengths[s], f)
            seg_files.append(f)
        listing = os.path.join(work, 'list.txt')
        with open(listing, 'w') as fh:
            fh.writelines(f"file '{f}'\n" for f in seg_files)
        joined = os.path.join(work, 'joined.mp4')
        run(['ffmpeg', '-y', '-f', 'concat', '-safe', '0', '-i', listing, '-c', 'copy', joined])

        # Words on screen: (key, text, font, size, centre x, centre y, from, to, fill, outline)
        sc = L['screen']
        st, ln = starts, lengths
        mallow, tavi, top = lay['mallow'], lay['tavi'], lay['top']
        end = total - 0.35
        words = [
            ('hook', sc['hook'], font, fit_size(sc['hook'], font, 230, 980), W // 2, top['y'], st['hook'], st['big'], '#FFFFFF', '#1B2A49'),
            ('big', sc['big'], font, fit_size(sc['big'], font, 250, lay['maxBigWidth']), mallow['x'], mallow['y'], st['big'], st['small'], '#FFFFFF', '#1B2A49'),
            ('small', sc['small'], font, fit_size(sc['small'], font, 150, lay['maxSmallWidth']), tavi['x'], tavi['y'], st['small'], st['both'], '#FFFFFF', '#1B2A49'),
            ('both_big', sc['big'], font, fit_size(sc['big'], font, 210, lay['maxBigWidth']), mallow['x'], mallow['y'], st['both'], st['turn'], '#FFFFFF', '#1B2A49'),
            ('both_small', sc['small'], font, fit_size(sc['small'], font, 140, lay['maxSmallWidth']), tavi['x'], tavi['y'], st['both'] + 0.35, st['turn'], '#FFFFFF', '#1B2A49'),
            ('turn', sc['turn'], font, fit_size(sc['turn'], font, 150, 980), W // 2, top['y'], st['turn'], st['pause'] + ln['pause'], '#FFFFFF', '#1B2A49'),
            ('q', '?', font, 330, W // 2, top['y'] + 300, st['pause'] + 0.2, st['praise'], '#FFD23F', '#1B2A49'),
            ('praise', sc['praise'], font, fit_size(sc['praise'], font, 220, lay['maxBigWidth']), mallow['x'], mallow['y'], st['praise'], end, '#FFFFFF', '#1B2A49'),
            ('tick', '\u2713', tick_font, 210, mallow['x'] + lay['tickDx'], mallow['y'] + lay['tickDy'], st['praise'] + 0.05, end, '#2EB872', '#FFFFFF'),
        ]
        word_inputs, overlays = [], []
        for key, text, fpath, size, cx, cy, s0, s1, fill, stroke in words:
            png = os.path.join(work, f'word_{key}.png')
            ww, wh = word_png(text, fpath, size, png, fill, stroke)
            word_inputs.append(png)
            overlays.append((key, cx - ww // 2, cy - wh // 2, s0, s1))
        start_png = os.path.join(ROOT, spec['clips']['startFrame'])
        fade_at = end

        # Sound.
        music = os.path.join(work, 'music.wav')
        sfx = os.path.join(work, 'sfx.wav')
        moohoo_at = st['praise'] + 0.1 + vlen['praise'] + 0.05
        make_music(total, starts, lengths, music)
        make_sfx(starts, lengths, total, moohoo_at, sfx)
        voice_at = {
            'hook': st['hook'] + 0.15, 'big': st['big'] + 0.15, 'small': st['small'] + 0.15,
            'both': st['both'] + 0.05, 'turn': st['turn'] + 0.05, 'praise': st['praise'] + 0.1,
        }
        inputs = ['-i', joined, '-loop', '1', '-t', f'{total:.3f}', '-i', start_png, '-i', music, '-i', sfx]
        amix_in, chains = [], []
        idx = 4
        for k in ['hook', 'big', 'small', 'both', 'turn', 'praise']:
            inputs += ['-i', os.path.join(work, f'v_{k}.wav')]
            ms = int(voice_at[k] * 1000)
            chains.append(f'[{idx}:a]adelay={ms}:all=1,volume=1.6[a{k}]')
            amix_in.append(f'[a{k}]')
            idx += 1
        inputs += ['-i', os.path.join(work, 'v_moo.wav')]
        chains.append(f'[{idx}:a]adelay={int(moohoo_at * 1000)}:all=1,volume=1.3[amoo]')
        amix_in.append('[amoo]')
        chains.append('[2:a]volume=0.30[amus]')
        chains.append('[3:a]volume=0.55[asfx]')
        audio_graph = ';'.join(chains) + ';' + ''.join(amix_in + ['[amus]', '[asfx]']) + \
            f'amix=inputs={len(amix_in) + 2}:normalize=0,atrim=duration={total:.3f},' \
            'loudnorm=I=-14:TP=-1.5:LRA=11,aresample=44100[a]'

        # Pictures graph: each word fades in and out at its moment; the last
        # moment fades into the very first frame, so the replay is seamless.
        idx += 1
        vchain, last = [], '0:v'
        for n, (key, x, y, s0, s1) in enumerate(overlays):
            inputs += ['-loop', '1', '-t', f'{total:.3f}', '-i', word_inputs[n]]
            vchain.append(f'[{idx}:v]format=rgba,fade=t=in:st={s0:.3f}:d=0.12:alpha=1,'
                          f'fade=t=out:st={max(s0, s1 - 0.12):.3f}:d=0.12:alpha=1[w{n}]')
            vchain.append(f"[{last}][w{n}]overlay={x}:{y}:enable='between(t,{s0:.3f},{s1:.3f})'[o{n}]")
            last = f'o{n}'
            idx += 1
        vchain.append(f'[1:v]scale={W + 8}:{H + 8}:flags=lanczos,crop={W}:{H},format=rgba,'
                      f'fade=t=in:st={fade_at:.3f}:d=0.3:alpha=1[first]')
        vchain.append(f"[{last}][first]overlay=0:0:enable='gte(t,{fade_at:.3f})',format=yuv420p[v]")
        graph = ';'.join(vchain)

        os.makedirs(out_dir, exist_ok=True)
        out = os.path.join(out_dir, f"{spec['id']}-{lang}.mp4")
        run(['ffmpeg', '-y', *inputs, '-filter_complex', graph + ';' + audio_graph,
             '-map', '[v]', '-map', '[a]', '-t', f'{total:.3f}', '-r', str(FPS),
             '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p',
             '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out])
        return out, total, tempo


def main():
    spec_path = sys.argv[1]
    with open(spec_path, encoding='utf-8') as fh:
        spec = json.load(fh)
    langs = sys.argv[2:] or list(spec['languages'])
    out_dir = os.path.join(ROOT, spec['outDir'])
    for lang in langs:
        try:
            out, total, tempo = render_language(spec, lang, out_dir)
        except subprocess.CalledProcessError as err:
            print(f'{lang}: FAILED\n{err.stderr.decode(errors="replace")[-2500:]}')
            raise
        print(f'{lang}: {os.path.relpath(out, ROOT)}  {total:.2f}s  voice speed x{tempo:.2f}')


if __name__ == '__main__':
    main()
