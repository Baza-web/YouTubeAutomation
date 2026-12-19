#!/usr/bin/env python3
"""Script sheet for the kids reels: every spoken line, on-screen word, title and
caption, side by side in all six languages, so a native speaker can check them.

Usage:
  python3 tools/kids-reel/script_sheet.py OUT.md [OUT.html] [reel-XX ...]

The Markdown goes in docs/; the HTML prints to a PDF (Hindi and Arabic need a
browser to shape the letters correctly).
"""
import glob
import html
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
LANGS = [('en', 'English'), ('es', 'Spanish (Mexico)'), ('pt', 'Portuguese (Brazil)'), ('hi', 'Hindi'),
         ('id', 'Indonesian'), ('ar', 'Arabic')]
TEACHES = {
    '02': 'First word: ball (18 months-2)', '03': 'Colour red (2-3)', '04': 'Everyday food vs treat (3-5)',
    '05': 'Brushing teeth + counting 1-5 (2-4)', '06': 'Feelings: happy (2-4)', '07': 'Animal sounds: cow (18 months-3)',
    '08': 'Opposites: tall and short (3-4)', '09': 'Rain clothes words (2-3)', '10': 'Colour blue (2-3)',
}
LINE_NAMES = {
    'hook': 'Opening', 'turn': '"Your turn!"', 'praise': 'Answer + praise', 'did': '"You did it!"', 'word': 'Main word', 'q': 'Question',
    'n1': '1', 'n2': '2', 'n3': '3', 'n4': '4', 'n5': '5',
}


def load(path):
    with open(path, encoding='utf-8') as fh:
        return json.load(fh)


def spoken_order(spec):
    keys = []
    for b in spec['beats']:
        for k in b.get('say', []):
            if k not in keys:
                keys.append(k)
    return keys


def reel_title(spec):
    return spec['languages']['en']['title']


def what_happens(spec):
    p = spec.get('pictures', {})
    out = []
    for k in ('clip1', 'clip2'):
        if k in p:
            out.append(p[k]['prompt'].split(' Camera locked off')[0])
    return out


def md_table(rows):
    lines = ['| | ' + ' | '.join(n for _, n in LANGS) + ' |', '|---' * (len(LANGS) + 1) + '|']
    for name, cells in rows:
        lines.append(f'| **{name}** | ' + ' | '.join(c.replace('|', '/').replace('\n', ' ') for c in cells) + ' |')
    return '\n'.join(lines)


def rows_for(spec):
    langs = spec['languages']
    said, shown, posts = [], [], []
    for k in spoken_order(spec):
        if k.startswith('mallow:'):
            said.append(('Mallow', ['Moooo! (same in every language)'] * len(LANGS)))
            continue
        said.append((LINE_NAMES.get(k, k), [langs[c]['say'][k] for c, _ in LANGS]))
    for k in langs['en']['screen']:
        shown.append((LINE_NAMES.get(k, k), [langs[c]['screen'].get(k, '') for c, _ in LANGS]))
    posts.append(('Title', [langs[c]['title'] for c, _ in LANGS]))
    posts.append(('Caption', [langs[c]['caption'] for c, _ in LANGS]))
    posts.append(('Hashtags', [langs[c]['hashtags'] for c, _ in LANGS]))
    return said, shown, posts


def build(paths):
    specs = [load(p) for p in paths]
    md = ['# Tavi & Mallow: Reels 2 to 10, scripts in six languages', '',
          'Written 19 December 2026. Nothing here has been made into video or posted yet.', '',
          'Every reel follows the same rule: one idea said three times, then "Your turn!", a quiet pause of 2-2.5 '
          'seconds for the child to answer, then the answer and "You did it!" with Mallow\'s bell and "Moo-hoo!". '
          'Each reel is 15 seconds or less in every language, and the last moment fades back into the first so it loops.',
          '',
          '**Before any reel goes out, a native speaker checks every line, word, title and caption in their language.** '
          'Tavi is kept neither boy nor girl. Where a language has to pick a form (for example Arabic سعيد / سعيدة), '
          'we used the everyday default; the checker can change it.', '',
          '| Reel | Series | Scene | Teaches |', '|---|---|---|---|']
    for s in specs:
        md.append(f"| {s['id'][5:7]}. {reel_title(s)} | {s['series']} | {s['background']} | {TEACHES.get(s['id'][5:7], '')} |")
    md += ['', 'Pictures and clips still to make (Higgsfield): about 22.5 credits per reel (one start picture, '
           'one 8-second clip and one 6-second clip), about 200 credits for all nine. Voices, music, claps and '
           'bells are made for free.', '']
    for s in specs:
        said, shown, posts = rows_for(s)
        md += [f"## {s['id'][5:7]}. {reel_title(s)}", '',
               f"**Series:** {s['series']}. **Scene:** {s['background']}.", '', '**What happens on screen:**', '']
        md += [f'- {t}' for t in what_happens(s)]
        md += ['', '**Spoken lines**', '', md_table(said), '', '**Words on screen**', '', md_table(shown), '',
               '**Title, caption and hashtags**', '', md_table(posts), '']
        if s.get('note'):
            md += [f"**Notes:** {s['note']}", '']
    return specs, '\n'.join(md)


def build_html(specs):
    fonts = os.path.join(HERE, 'fonts')
    css = f"""
    @font-face {{ font-family: 'Baloo 2'; src: url('file://{fonts}/Baloo2-ExtraBold.ttf'); }}
    @font-face {{ font-family: 'Baloo Bhaijaan 2'; src: url('file://{fonts}/BalooBhaijaan2-ExtraBold.ttf'); }}
    td.hi {{ font-family: 'Baloo 2', sans-serif; font-weight: 400; }}
    td.ar {{ font-family: 'Baloo Bhaijaan 2', sans-serif; }}
    """ + """
    @page { size: A4 landscape; margin: 12mm; }
    body { font-family: 'Noto Sans', 'Noto Sans Devanagari', 'Noto Sans Arabic', 'DejaVu Sans', sans-serif;
           color: #1B2A49; font-size: 10.5px; }
    h1 { font-size: 22px; margin: 0 0 6px; } h2 { font-size: 16px; margin: 0 0 6px; color: #1B2A49; }
    .reel { page-break-before: always; }
    table { border-collapse: collapse; width: 100%; margin: 4px 0 10px; table-layout: fixed; }
    th, td { border: 1px solid #d5dbe8; padding: 4px 5px; vertical-align: top; text-align: left; }
    th { background: #EEF6F6; } td.k { font-weight: 700; width: 9%; background: #FAF7F0; }
    td.ar { direction: rtl; text-align: right; }
    .lead { background: #FFF6D9; border-left: 4px solid #F2B630; padding: 6px 10px; margin: 8px 0; }
    ul { margin: 4px 0 8px 16px; padding: 0; } .muted { color: #5b6680; }
    """
    out = [f'<!doctype html><html><head><meta charset="utf-8"><title>Tavi and Mallow scripts</title><style>{css}</style></head><body>']
    out.append('<h1>Tavi &amp; Mallow: Reels 2 to 10 in six languages</h1>')
    out.append('<p class="muted">Script sheet for the native-speaker check. Written 19 December 2026. Nothing has been posted.</p>')
    out.append('<div class="lead"><b>Please check every line in your language:</b> is it natural for a 2-4 year old, '
               'is the grammar right, does the title read well? Tavi is neither boy nor girl. Mark changes on the page '
               'or send them back; we re-record the voice in a minute.</div>')
    out.append('<table><tr><th>Reel</th><th>Series</th><th>Scene</th><th>Teaches (ages)</th><th>Title (English)</th></tr>')
    for s in specs:
        out.append(f"<tr><td>{s['id'][5:7]}</td><td>{html.escape(s['series'])}</td><td>{html.escape(s['background'])}</td>"
                   f"<td>{html.escape(TEACHES.get(s['id'][5:7], ''))}</td><td>{html.escape(reel_title(s))}</td></tr>")
    out.append('</table>')
    for s in specs:
        said, shown, posts = rows_for(s)
        out.append(f"<div class='reel'><h2>{s['id'][5:7]}. {html.escape(reel_title(s))}</h2>")
        out.append('<ul>' + ''.join(f'<li>{html.escape(t)}</li>' for t in what_happens(s)) + '</ul>')
        for label, rows in (('Spoken lines', said), ('Words on screen', shown), ('Title, caption, hashtags', posts)):
            out.append(f'<b>{label}</b><table><tr><th></th>' + ''.join(f'<th>{n}</th>' for _, n in LANGS) + '</tr>')
            for name, cells in rows:
                tds = ''.join(f"<td class='{c}'>{html.escape(v)}</td>" for (c, _), v in zip(LANGS, cells))
                out.append(f"<tr><td class='k'>{html.escape(name)}</td>{tds}</tr>")
            out.append('</table>')
        if s.get('note'):
            out.append(f"<p class='muted'><b>Notes:</b> {html.escape(s['note'])}</p>")
        out.append('</div>')
    out.append('</body></html>')
    return '\n'.join(out)


def main():
    args = sys.argv[1:]
    md_out = args[0]
    html_out = args[1] if len(args) > 1 and args[1].endswith('.html') else None
    picks = [a for a in args[1:] if a.startswith('reel-')]
    paths = sorted(glob.glob(os.path.join(HERE, 'reel-*.json')))
    paths = [p for p in paths if (os.path.basename(p)[:7] in picks) if picks] or \
        [p for p in paths if not os.path.basename(p).startswith('reel-01')]
    specs, md = build(paths)
    with open(md_out, 'w', encoding='utf-8') as fh:
        fh.write(md + '\n')
    if html_out:
        with open(html_out, 'w', encoding='utf-8') as fh:
            fh.write(build_html(specs))
    print(md_out, html_out or '')


if __name__ == '__main__':
    main()
