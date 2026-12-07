# Builds the new مُعلّمي logo (SVG) and renders every PNG used by capacitor-assets + the animated login logo.
from playwright.sync_api import sync_playwright
import pathlib, re
OUT = pathlib.Path(__file__).resolve().parent.parent

# --- the mark (1024 x 1024 coordinate space, everything inside the adaptive-icon safe zone) ---
def mark(anim=False, scale=1.0):
    a = lambda cls: f' class="{cls}"' if anim else ''
    return f'''<g transform="translate(512 512) scale({scale}) translate(-512 -512)">
  <defs>
    <linearGradient id="pg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#D5F5F0"/></linearGradient>
    <linearGradient id="bk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F0FFFC"/><stop offset="1" stop-color="#BDEFE7"/></linearGradient>
  </defs>
  <!-- open book -->
  <g{a('book')}>
    <path d="M512 616C440 574 332 568 238 602V784C332 752 440 758 512 806Z" fill="url(#bk)"/>
    <path d="M512 616C584 574 692 568 786 602V784C692 752 584 758 512 806Z" fill="#C6F1EA"/>
    <path d="M512 616V806" stroke="#0F766E" stroke-opacity=".35" stroke-width="8" stroke-linecap="round"/>
    <g stroke="#0F766E" stroke-opacity=".35" stroke-width="10" stroke-linecap="round" fill="none">
      <path d="M290 650C348 636 410 640 462 664"/><path d="M290 696C348 682 410 686 462 710"/>
      <path d="M562 664C614 640 676 636 734 650"/><path d="M562 710C614 686 676 682 734 696"/></g>
  </g>
  <!-- graduation cap -->
  <g{a('cap')}>
    <path d="M360 412V502C360 540 436 574 512 574C588 574 664 540 664 502V412L512 470Z" fill="#CFF1EC"/>
    <path d="M512 244L790 354L512 466L234 354Z" fill="url(#pg)"/>
    <path d="M512 466L790 354" stroke="#0F766E" stroke-opacity=".12" stroke-width="6"/>
  </g>
  <!-- tassel with a gold coin (payments) -->
  <g{a('tassel')} style="transform-origin:742px 372px">
    <path d="M512 354L742 372V486" stroke="#FBBF24" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <circle cx="742" cy="520" r="36" fill="#FBBF24"/><circle cx="742" cy="520" r="24" fill="none" stroke="#D97706" stroke-width="6"/>
    <circle cx="512" cy="354" r="11" fill="#FBBF24"/>
  </g>
  <!-- sparkle -->
  <path{a('spark')} style="transform-origin:818px 232px" d="M818 192C822 216 834 228 858 232C834 236 822 248 818 272C814 248 802 236 778 232C802 228 814 216 818 192Z" fill="#FDE68A"/>
</g>'''

BG_GRAD = '<radialGradient id="gl" cx="300" cy="210" r="520" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity=".28"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1FBFAE"/><stop offset=".55" stop-color="#0F766E"/><stop offset="1" stop-color="#074743"/></linearGradient>'
def svg(size, body): return f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 1024 1024"><defs>{BG_GRAD}</defs>{body}</svg>'
def glow(): return '<rect width="1024" height="1024" fill="url(#gl)"/>'

files = {
  'assets/icon-background.png': (1024, svg(1024, '<rect width="1024" height="1024" fill="url(#bg)"/>'+glow()), True),
  'assets/icon-foreground.png': (1024, svg(1024, mark()), True),
  # legacy (non-adaptive) icon: rounded tile, mark a little bigger
  'assets/icon-only.png': (1024, svg(1024, '<rect width="1024" height="1024" rx="230" fill="url(#bg)"/>'+glow().replace('<rect ','<rect clip-path="url(#rc)" ')+mark(scale=1.18)).replace('<defs>','<defs><clipPath id="rc"><rect width="1024" height="1024" rx="230"/></clipPath>',1), True),
}
def splash(bg, tile_extra=''):
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="2732" height="2732" viewBox="0 0 2732 2732"><defs>{BG_GRAD}<clipPath id="rc"><rect x="0" y="0" width="1024" height="1024" rx="230"/></clipPath></defs><rect width="2732" height="2732" fill="{bg}"/><g transform="translate(1066 1066) scale(.6)"><rect width="1024" height="1024" rx="230" fill="url(#bg)"/><rect width="1024" height="1024" fill="url(#gl)" clip-path="url(#rc)"/>{mark(scale=1.18)}</g></svg>'
files['assets/splash.png'] = (2732, splash('#F4F7F6'), False)
files['assets/splash-dark.png'] = (2732, splash('#0B2B28'), False)

# animated logo for the login screen (inline SVG, CSS animations; tap = the cap does a little toss)
login_svg = ('<svg id="logoSvg" class="logo3d" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="112" height="112" role="img" aria-label="شعار مُعلّمي">'
  f'<defs>{BG_GRAD}<clipPath id="rc"><rect width="1024" height="1024" rx="230"/></clipPath></defs>'
  '<rect width="1024" height="1024" rx="230" fill="url(#bg)"/><rect width="1024" height="1024" fill="url(#gl)" clip-path="url(#rc)"/>'
  + mark(anim=True, scale=1.18) + '</svg>')
(OUT/'scripts/login-logo.svg.txt').write_text(login_svg, encoding='utf-8')

with sync_playwright() as p:
    b = p.chromium.launch()
    for rel, (size, s, transparent) in files.items():
        pg = b.new_page(viewport={'width': size, 'height': size})
        pg.set_content(f'<html><body style="margin:0;background:transparent">{s}</body></html>')
        pg.screenshot(path=str(OUT/rel), omit_background=transparent, clip={'x':0,'y':0,'width':size,'height':size}); pg.close()
        print('wrote', rel)
    b.close()
