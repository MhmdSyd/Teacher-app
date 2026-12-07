#!/usr/bin/env python3
"""Builds the مُعلّمي logo: a mortarboard (teacher) over a schedule card whose gold cell is the next lecture.
Writes assets/*.png (launcher icon, adaptive foreground/background, splash) + assets/logo.svg + /tmp snippet for the login page."""
import subprocess, sys
from pathlib import Path

out = Path(sys.argv[1])            # .../mobile/assets
snippet_path = Path(sys.argv[2])   # file that receives the inline <svg> for the login page
out.mkdir(parents=True, exist_ok=True)

GRAD = '''<linearGradient id="{id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient>'''

GLOW = '<radialGradient id="%sgl"><stop offset="0" stop-color="#7FF2DF" stop-opacity=".42"/><stop offset="1" stop-color="#7FF2DF" stop-opacity="0"/></radialGradient>'

def art(cls=True):
    c = (lambda n: f' class="{n}"') if cls else (lambda n: '')
    cells = ''
    gold = (2, 0)  # column, row of the next lecture
    for r, cy in enumerate((662, 735)):
        for col, cx in enumerate((377, 467, 557, 647)):
            if (col, r) == gold:
                continue
            cells += f'<rect x="{cx-32}" y="{cy-24}" width="64" height="48" rx="13" fill="#BFE6E0"/>'
    return f'''
  <rect x="272" y="520" width="480" height="270" rx="58" fill="#000" opacity=".16" transform="translate(0 14)"/>
  <rect x="272" y="520" width="480" height="270" rx="58" fill="#FFFFFF"/>
  <path d="M272 578a58 58 0 0 1 58-58h364a58 58 0 0 1 58 58v22H272z" fill="#CFF1EC"/>
  <circle cx="352" cy="560" r="11" fill="#0F766E"/><circle cx="392" cy="560" r="11" fill="#0F766E" opacity=".45"/><circle cx="432" cy="560" r="11" fill="#0F766E" opacity=".45"/>
  {cells}
  <g{c("gold")}><rect x="525" y="638" width="64" height="48" rx="13" fill="#FBBF24"/>
  <polyline points="541,662 553,674 575,650" fill="none" stroke="#FFFFFF" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/></g>
  <g{c("cap")}>
    <path d="M362 360V450Q512 510 662 450V360Z" fill="#CFE9E5"/>
    <polygon points="512,222 796,332 512,442 228,332" fill="#000" opacity=".16" transform="translate(0 14)"/>
    <polygon points="512,222 796,332 512,442 228,332" fill="#FFFFFF"/>
    <polygon points="512,222 796,332 512,332 228,332" fill="#E9F8F5" opacity=".0"/>
    <circle cx="512" cy="332" r="17" fill="#0F766E"/>
    <path d="M512 332L752 340" fill="none" stroke="#FBBF24" stroke-width="9" stroke-linecap="round"/>
    <g{c("tassel")}><path d="M752 340V424" fill="none" stroke="#FBBF24" stroke-width="9" stroke-linecap="round"/>
    <rect x="738" y="420" width="28" height="44" rx="12" fill="#FBBF24"/></g>
  </g>'''

def icon_svg(size=1024, rounded=True, cls=False, uid='g'):
    rect = '<rect width="1024" height="1024" rx="228" fill="url(#%s)"/>' % uid if rounded else '<rect width="1024" height="1024" fill="url(#%s)"/>' % uid
    glow = '<circle cx="800" cy="170" r="470" fill="url(#%sgl)"/>' % uid
    clip = '<clipPath id="%sc"><rect width="1024" height="1024" rx="228"/></clipPath>' % uid
    body = f'<g clip-path="url(#{uid}c)">{glow}</g>' if rounded else glow
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="{size}" height="{size}">
<defs>{GRAD.format(id=uid, a="#1CB5A3", b="#0A5F58")}{clip}{GLOW % uid}</defs>
{rect}{body}{art(cls)}
</svg>'''

def fg_svg():
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">{art(False)}</svg>'''

def bg_svg():
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024"><defs>{GRAD.format(id="g", a="#1CB5A3", b="#0A5F58")}{GLOW % "g"}</defs>
<rect width="1024" height="1024" fill="url(#g)"/><circle cx="800" cy="170" r="470" fill="url(#ggl)"/></svg>'''

def splash_svg(dark):
    a, b = ("#0C3F3A", "#04201D") if dark else ("#1CB5A3", "#0A5F58")
    inner = icon_svg(1024, True, False, 'si').replace('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">', '<g transform="translate(1066 1066) scale(0.58)">').replace('</svg>', '</g>')
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2732 2732" width="2732" height="2732"><defs>{GRAD.format(id="sg", a=a, b=b)}</defs>
<rect width="2732" height="2732" fill="url(#sg)"/>{inner}</svg>'''

def render(svg, name, size):
    src = out / (name + '.svg.tmp')
    src.write_text(svg, encoding='utf-8')
    subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), str(src), '-o', str(out / name)], check=True)
    src.unlink()

render(icon_svg(1024, True, False, 'ic'), 'icon-only.png', 1024)
render(fg_svg(), 'icon-foreground.png', 1024)
render(bg_svg(), 'icon-background.png', 1024)
render(splash_svg(False), 'splash.png', 2732)
render(splash_svg(True), 'splash-dark.png', 2732)
(out / 'logo.svg').write_text(icon_svg(1024, True, False, 'lg'), encoding='utf-8')
snippet_path.write_text(icon_svg(84, True, True, 'lo').replace('width="84" height="84"', 'width="100%" height="100%" aria-hidden="true" focusable="false"'), encoding='utf-8')
print('ok')
