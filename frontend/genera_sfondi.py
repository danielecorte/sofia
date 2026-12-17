"""Genera gli sfondi del chiosco di sofIA (SVG 1920x1080, ritagliati a riempire lo schermo).

Il centro resta tranquillo: lì sta sofIA. I dettagli stanno ai lati e in basso.
Uso: python3 genera_sfondi.py   (scrive in renderer/sfondi; i file generati vanno nel repository)
"""
import math
import random
import sys
from pathlib import Path

W, H = 1920, 1080
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "renderer" / "sfondi"
OUT.mkdir(parents=True, exist_ok=True)


def svg(body: str, defs: str = "") -> str:
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" '
            f'preserveAspectRatio="xMidYMid slice">\n<defs>{defs}</defs>\n{body}\n</svg>\n')


def vignette(id_: str, color: str = "#000", opacity: float = 0.18) -> tuple[str, str]:
    d = (f'<radialGradient id="{id_}" cx="50%" cy="45%" r="75%">'
         f'<stop offset="60%" stop-color="{color}" stop-opacity="0"/>'
         f'<stop offset="100%" stop-color="{color}" stop-opacity="{opacity}"/></radialGradient>')
    return d, f'<rect width="{W}" height="{H}" fill="url(#{id_})"/>'


PINE = ('<symbol id="pino" viewBox="0 0 100 200" overflow="visible">'
        '<rect x="44" y="165" width="12" height="35" fill="#6b4a33"/>'
        '<polygon points="50,0 82,62 18,62"/><polygon points="50,35 90,115 10,115"/>'
        '<polygon points="50,80 100,172 0,172"/></symbol>')
PINE_SNOW = ('<symbol id="pino-neve" viewBox="0 0 100 200" overflow="visible">'
             '<rect x="44" y="165" width="12" height="35" fill="#4a3426"/>'
             '<polygon points="50,0 82,62 18,62"/><polygon points="50,35 90,115 10,115"/>'
             '<polygon points="50,80 100,172 0,172"/>'
             '<path d="M50,0 L64,27 Q57,24 50,30 Q43,24 36,27 Z" fill="#f4f8ff"/>'
             '<path d="M50,35 L68,71 Q60,64 52,72 Q44,63 32,71 Z" fill="#eef4ff"/>'
             '<path d="M50,80 L74,124 Q64,116 54,125 Q44,114 26,124 Z" fill="#e8f0ff"/></symbol>')


def pine(x, y, h, color, snow=False, opacity=1.0):
    w = h / 2
    ref = "#pino-neve" if snow else "#pino"
    return (f'<use href="{ref}" x="{x - w / 2:.0f}" y="{y - h:.0f}" width="{w:.0f}" height="{h:.0f}" '
            f'fill="{color}" opacity="{opacity}"/>')


def hills(y, amp, color, seed, steps=8):
    r = random.Random(seed)
    pts = [(0, y)]
    for i in range(1, steps + 1):
        pts.append((W * i / steps, y + r.uniform(-amp, amp)))
    d = f"M0,{H} L0,{pts[0][1]:.0f} "
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        cx = (x0 + x1) / 2
        d += f"Q{x0 + (x1 - x0) / 4:.0f},{y0:.0f} {cx:.0f},{(y0 + y1) / 2:.0f} T{x1:.0f},{y1:.0f} "
    d += f"L{W},{H} Z"
    return f'<path d="{d}" fill="{color}"/>'


# ----------------------------------------------------------------------------------------------- stanza
def stanza():
    r = random.Random(1)
    defs = [
        '<linearGradient id="muro" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7e9dc"/>'
        '<stop offset="1" stop-color="#efd8c6"/></linearGradient>',
        '<linearGradient id="pavimento" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c0906a"/>'
        '<stop offset="1" stop-color="#9a6a49"/></linearGradient>',
        '<linearGradient id="cielo-finestra" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9fd3f2"/>'
        '<stop offset="1" stop-color="#fbeedb"/></linearGradient>',
        '<radialGradient id="luce-lampada" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#ffe7a8" '
        'stop-opacity=".75"/><stop offset="1" stop-color="#ffe7a8" stop-opacity="0"/></radialGradient>',
        '<radialGradient id="tappeto" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#d98fa8"/>'
        '<stop offset=".7" stop-color="#c77b96"/><stop offset="1" stop-color="#b56a86"/></radialGradient>',
    ]
    b = ['<rect width="1920" height="1080" fill="url(#muro)"/>']
    # carta da parati: puntini leggeri
    for y in range(60, 650, 70):
        for x in range(40 + (y // 70 % 2) * 35, 1920, 70):
            b.append(f'<circle cx="{x}" cy="{y}" r="3" fill="#e6c9b6" opacity=".55"/>')
    # boiserie
    b.append('<rect y="660" width="1920" height="170" fill="#ead0bf"/>')
    b.append('<rect y="652" width="1920" height="12" fill="#f9efe6"/>')
    for x in range(30, 1920, 240):
        b.append(f'<rect x="{x}" y="690" width="200" height="110" rx="6" fill="none" stroke="#dcbca8" stroke-width="4"/>')
    # pavimento a doghe
    b.append('<rect y="820" width="1920" height="260" fill="url(#pavimento)"/>')
    b.append('<rect y="816" width="1920" height="10" fill="#8a5d40"/>')
    for i, y in enumerate(range(860, 1080, 44)):
        b.append(f'<line x1="0" y1="{y}" x2="1920" y2="{y}" stroke="#8d5f41" stroke-width="2" opacity=".5"/>')
        for x in range((i % 3) * 110, 1920, 330):
            b.append(f'<line x1="{x}" y1="{y - 44}" x2="{x}" y2="{y}" stroke="#8d5f41" stroke-width="2" opacity=".4"/>')
    # tappeto
    b.append('<ellipse cx="960" cy="960" rx="520" ry="80" fill="url(#tappeto)" opacity=".9"/>')
    b.append('<ellipse cx="960" cy="960" rx="470" ry="62" fill="none" stroke="#f3c3d3" stroke-width="5" opacity=".8"/>')
    # finestra a sinistra
    b.append('<rect x="140" y="150" width="440" height="470" rx="10" fill="#fdf8f2"/>')
    b.append('<rect x="165" y="175" width="390" height="420" fill="url(#cielo-finestra)"/>')
    b.append('<circle cx="470" cy="300" r="46" fill="#fff6c8" opacity=".9"/>')
    b.append(hills(500, 30, "#a9d3a1", 3, 4).replace(f'M0,{H}', 'M165,595').replace(f'L{W},{H}', 'L555,595')
             .replace('L0,', 'L165,'))
    b.append('<rect x="165" y="500" width="390" height="95" fill="#9fcf98"/>')
    for (cx, cy, s) in ((260, 250, 1), (400, 215, .8)):
        b.append(f'<g fill="#fff" opacity=".9" transform="translate({cx},{cy}) scale({s})">'
                 '<ellipse cx="0" cy="0" rx="48" ry="22"/><ellipse cx="30" cy="-12" rx="32" ry="24"/>'
                 '<ellipse cx="-28" cy="-6" rx="26" ry="18"/></g>')
    b.append('<rect x="352" y="175" width="16" height="420" fill="#fdf8f2"/>')
    b.append('<rect x="165" y="378" width="390" height="16" fill="#fdf8f2"/>')
    b.append('<rect x="120" y="615" width="480" height="22" rx="6" fill="#f3e4d6"/>')
    # tende
    for side, x0 in (("l", 95), ("r", 545)):
        d = (f"M{x0},120 L{x0 + 80},120 Q{x0 + 60},380 {x0 + 95},660 L{x0 - 5},660 Q{x0 + 20},380 {x0},120 Z")
        b.append(f'<path d="{d}" fill="#e99ab3"/>')
        for k in range(1, 4):
            xx = x0 + k * 20
            b.append(f'<path d="M{xx},125 Q{xx - 5},400 {xx + 8},655" stroke="#d6829e" stroke-width="4" fill="none"/>')
    b.append('<rect x="80" y="108" width="580" height="16" rx="8" fill="#b98a66"/>')
    # pianta a sinistra
    b.append('<path d="M640,830 L655,745 L735,745 L750,830 Z" fill="#d9825b"/>')
    for a in range(-70, 75, 18):
        ang = math.radians(a - 90)
        x2, y2 = 695 + math.cos(ang) * 120, 745 + math.sin(ang) * 120
        b.append(f'<path d="M695,745 Q{695 + math.cos(ang) * 50 - 20},{745 + math.sin(ang) * 70} {x2:.0f},{y2:.0f}" '
                 f'stroke="#5e9e6a" stroke-width="9" fill="none" stroke-linecap="round"/>')
        b.append(f'<ellipse cx="{x2:.0f}" cy="{y2:.0f}" rx="20" ry="10" fill="#6cb37a" '
                 f'transform="rotate({a} {x2:.0f} {y2:.0f})"/>')
    # libreria a destra
    b.append('<rect x="1470" y="260" width="330" height="570" rx="8" fill="#a8744f"/>')
    b.append('<rect x="1488" y="278" width="294" height="534" fill="#8c5d3e"/>')
    colors = ["#e07a7a", "#7aa6e0", "#f0c36d", "#8fc98f", "#c49ae0", "#f29e6d", "#6dc7c2", "#e8e2d6"]
    for sy in (300, 440, 580, 720):
        b.append(f'<rect x="1488" y="{sy + 112}" width="294" height="14" fill="#b88560"/>')
        x = 1498
        while x < 1760:
            w = r.randint(16, 30)
            h = r.randint(70, 105)
            if r.random() < .12:
                b.append(f'<rect x="{x}" y="{sy + 112 - 24}" width="60" height="24" rx="3" fill="{r.choice(colors)}"/>')
                x += 66
                continue
            b.append(f'<rect x="{x}" y="{sy + 112 - h}" width="{w}" height="{h}" rx="2" fill="{r.choice(colors)}"/>')
            x += w + 3
    b.append('<path d="M1600,262 L1610,215 L1660,215 L1670,262 Z" fill="#7fb6a4"/>')
    for k in range(7):
        a = math.radians(-160 + k * 22)
        b.append(f'<path d="M1635,218 q{math.cos(a) * 30:.0f},{math.sin(a) * 50 - 20:.0f} {math.cos(a) * 70:.0f},'
                 f'{math.sin(a) * 60:.0f}" stroke="#4f9a63" stroke-width="7" fill="none" stroke-linecap="round"/>')
    # lampada da terra
    b.append('<circle cx="1355" cy="380" r="230" fill="url(#luce-lampada)"/>')
    b.append('<rect x="1349" y="420" width="12" height="400" fill="#6b5a4e"/>')
    b.append('<ellipse cx="1355" cy="822" rx="55" ry="12" fill="#6b5a4e"/>')
    b.append('<path d="M1295,420 L1415,420 L1390,330 L1320,330 Z" fill="#f4c98a" stroke="#d29a5e" stroke-width="4"/>')
    # quadretto e mensola sopra la boiserie, a destra del centro
    b.append('<rect x="1180" y="250" width="150" height="120" rx="6" fill="#fff8ef" stroke="#c99a72" stroke-width="10"/>')
    b.append('<path d="M1195,355 L1235,300 L1265,335 L1285,315 L1318,355 Z" fill="#9cc7a0"/>')
    b.append('<circle cx="1290" cy="282" r="13" fill="#f6c66b"/>')
    # lucine in alto
    pts = [(x, 70 + 35 * math.sin(x / 1920 * math.pi * 3)) for x in range(0, 1921, 20)]
    b.append('<polyline points="' + " ".join(f"{x},{y:.0f}" for x, y in pts) +
             '" fill="none" stroke="#7a6a5e" stroke-width="2"/>')
    bulb = ["#ffd56b", "#ff9fb5", "#9fd7ff", "#b9f3a4"]
    for i, (x, y) in enumerate(pts[::4]):
        c = bulb[i % 4]
        b.append(f'<circle cx="{x}" cy="{y + 9:.0f}" r="16" fill="{c}" opacity=".25"/>'
                 f'<circle cx="{x}" cy="{y + 9:.0f}" r="7" fill="{c}"/>')
    vd, vb = vignette("vign", "#5a3a2a", .22)
    defs.append(vd)
    b.append(vb)
    return svg("\n".join(b), "".join(defs))


# ----------------------------------------------------------------------------------------------- bosco
def bosco():
    r = random.Random(7)
    defs = [
        PINE,
        '<linearGradient id="cielo" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b9e2fb"/>'
        '<stop offset=".7" stop-color="#e9f6ec"/><stop offset="1" stop-color="#fff3d6"/></linearGradient>',
        '<radialGradient id="sole" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#fffbe6"/>'
        '<stop offset=".25" stop-color="#fff1b3" stop-opacity=".9"/><stop offset="1" stop-color="#fff1b3" '
        'stop-opacity="0"/></radialGradient>',
        '<linearGradient id="prato" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9ccf7f"/>'
        '<stop offset="1" stop-color="#5f9e55"/></linearGradient>',
        '<linearGradient id="raggio" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" '
        'stop-opacity=".45"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>',
    ]
    b = ['<rect width="1920" height="1080" fill="url(#cielo)"/>',
         '<circle cx="1560" cy="170" r="260" fill="url(#sole)"/>']
    for (cx, cy, s) in ((380, 170, 1.3), (900, 110, .9), (1250, 230, 1.1)):
        b.append(f'<g fill="#fff" opacity=".85" transform="translate({cx},{cy}) scale({s})">'
                 '<ellipse cx="0" cy="0" rx="70" ry="26"/><ellipse cx="40" cy="-16" rx="46" ry="30"/>'
                 '<ellipse cx="-38" cy="-8" rx="38" ry="22"/></g>')
    b.append(hills(520, 70, "#c4d9e6", 11, 6))
    b.append(hills(600, 50, "#a9cdb6", 12, 7))
    # file di alberi: lontani chiari, vicini scuri; più radi al centro
    rows = [(640, 90, 160, "#8fbf9d", 30), (700, 140, 230, "#6fa982", 44), (780, 200, 330, "#4f8e66", 70)]
    for base, hmin, hmax, color, step in rows:
        b.append(hills(base + 30, 20, color, base, 9))
        x = -40
        while x < 1960:
            center = abs(x - 960) < 330
            if not (center and r.random() < .75):
                b.append(pine(x, base + 40 + r.uniform(-10, 10), r.uniform(hmin, hmax), color))
            x += step + r.uniform(0, step * .6)
    # raggi di sole
    for k in range(5):
        x0 = 1450 + k * 40
        b.append(f'<polygon points="{x0},0 {x0 + 60},0 {x0 - 520 + k * 60},1080 {x0 - 700 + k * 60},1080" '
                 f'fill="url(#raggio)" opacity=".35"/>')
    # prato
    b.append(hills(860, 25, "url(#prato)", 99, 6))
    for _ in range(140):
        x, y = r.uniform(0, 1920), r.uniform(900, 1075)
        if abs(x - 960) < 250 and y < 980:
            continue
        b.append(f'<path d="M{x:.0f},{y:.0f} q-4,-18 -10,-26 M{x:.0f},{y:.0f} q2,-20 8,-28" stroke="#4e8c47" '
                 f'stroke-width="3" fill="none"/>')
    for _ in range(70):
        x, y = r.uniform(0, 1920), r.uniform(910, 1070)
        c = r.choice(["#fff", "#ffd1dc", "#ffe48a", "#c9b6ff"])
        b.append(f'<g transform="translate({x:.0f},{y:.0f})">' +
                 "".join(f'<circle cx="{math.cos(a) * 5:.1f}" cy="{math.sin(a) * 5:.1f}" r="4" fill="{c}"/>'
                         for a in [i * 2 * math.pi / 5 for i in range(5)]) +
                 '<circle r="3" fill="#f6b73c"/></g>')
    # funghetti e alberi grandi ai lati
    for x, y in ((310, 1000), (350, 1015), (1600, 990)):
        b.append(f'<rect x="{x - 5}" y="{y - 22}" width="10" height="24" rx="4" fill="#f4ead8"/>'
                 f'<path d="M{x - 22},{y - 20} Q{x},{y - 52} {x + 22},{y - 20} Z" fill="#e2574c"/>'
                 f'<circle cx="{x - 7}" cy="{y - 31}" r="4" fill="#fff"/><circle cx="{x + 8}" cy="{y - 27}" r="3" fill="#fff"/>')
    for x, h in ((70, 760), (230, 620), (1700, 640), (1870, 800)):
        b.append(pine(x, 1080, h, "#3d7553"))
    vd, vb = vignette("vign", "#163a24", .25)
    defs.append(vd)
    b.append(vb)
    return svg("\n".join(b), "".join(defs))


# ----------------------------------------------------------------------------------------------- natale
def natale():
    r = random.Random(25)
    defs = [
        PINE_SNOW,
        '<linearGradient id="notte" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0c1838"/>'
        '<stop offset=".6" stop-color="#28427c"/><stop offset="1" stop-color="#4e6aa6"/></linearGradient>',
        '<radialGradient id="luna" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#fffbe8"/>'
        '<stop offset=".3" stop-color="#fff6d0" stop-opacity=".5"/><stop offset="1" stop-color="#fff6d0" '
        'stop-opacity="0"/></radialGradient>',
        '<linearGradient id="neve" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f3f7ff"/>'
        '<stop offset="1" stop-color="#cfdcf3"/></linearGradient>',
        '<radialGradient id="finestra" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#ffd27a" '
        'stop-opacity=".6"/><stop offset="1" stop-color="#ffd27a" stop-opacity="0"/></radialGradient>',
        '<radialGradient id="stella-glow" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#fff4b0" '
        'stop-opacity=".9"/><stop offset="1" stop-color="#fff4b0" stop-opacity="0"/></radialGradient>',
    ]
    b = ['<rect width="1920" height="1080" fill="url(#notte)"/>']
    for _ in range(170):
        x, y = r.uniform(0, 1920), r.uniform(0, 620)
        s = r.choice([1, 1, 1.5, 2, 2.5])
        b.append(f'<circle cx="{x:.0f}" cy="{y:.0f}" r="{s}" fill="#fff" opacity="{r.uniform(.4, 1):.2f}"/>')
    b.append('<circle cx="330" cy="170" r="190" fill="url(#luna)"/>'
             '<circle cx="330" cy="170" r="62" fill="#fff8dc"/>'
             '<circle cx="355" cy="150" r="56" fill="#0f1d42" opacity=".0"/>')
    b.append(hills(600, 60, "#9fb3d9", 4, 6))
    b.append(hills(660, 40, "#c3d1ec", 5, 7))
    for x in range(-30, 1960, 55):
        if abs(x - 960) < 300 and r.random() < .8:
            continue
        b.append(pine(x, 690 + r.uniform(-15, 15), r.uniform(110, 190), "#2e5b54", snow=True, opacity=.9))
    # casette a sinistra
    for (x, y, s) in ((150, 800, 1.0), (390, 770, .8)):
        g = [f'<g transform="translate({x},{y}) scale({s})">',
             '<rect x="0" y="0" width="200" height="140" fill="#b0604a"/>',
             '<path d="M-20,5 L100,-90 L220,5 Z" fill="#7a3b33"/>',
             '<path d="M-26,8 Q100,-110 226,8 L220,-4 L100,-96 L-20,-4 Z" fill="#f4f8ff"/>',
             '<rect x="140" y="-80" width="26" height="60" fill="#8a4a3b"/>',
             '<rect x="136" y="-88" width="34" height="12" rx="4" fill="#f4f8ff"/>',
             '<circle cx="62" cy="55" r="70" fill="url(#finestra)"/>',
             '<rect x="35" y="30" width="54" height="50" fill="#ffd27a"/>',
             '<path d="M62,30 V80 M35,55 H89" stroke="#7a3b33" stroke-width="5"/>',
             '<rect x="125" y="60" width="45" height="80" fill="#6b3229"/>',
             '<circle cx="160" cy="100" r="4" fill="#f6c66b"/>',
             '<path d="M100,-20 a10,10 0 1,1 0.1,0" fill="none"/>',
             '</g>']
        b.append("".join(g))
        for k in range(3):  # fumo
            b.append(f'<circle cx="{x + 153 * s + k * 14}" cy="{y - 110 * s - k * 30}" r="{12 + k * 5}" '
                     f'fill="#dfe7f5" opacity="{.35 - k * .09:.2f}"/>')
    # neve a terra
    b.append(hills(900, 30, "url(#neve)", 77, 6))
    for _ in range(60):
        x, y = r.uniform(0, 1920), r.uniform(930, 1070)
        b.append(f'<ellipse cx="{x:.0f}" cy="{y:.0f}" rx="{r.uniform(20, 60):.0f}" ry="5" fill="#bfcde8" opacity=".5"/>')
    # albero di Natale a destra
    tx, ty = 1580, 1000
    tiers = [(0, 380, 300), (110, 320, 250), (210, 250, 190), (290, 180, 130)]
    b.append(f'<circle cx="{tx}" cy="{ty - 520}" r="420" fill="url(#stella-glow)" opacity=".25"/>')
    b.append(f'<rect x="{tx - 25}" y="{ty - 40}" width="50" height="60" fill="#6b4226"/>')
    for i, (dy, w, h) in enumerate(tiers):
        base = ty - 30 - dy
        b.append(f'<path d="M{tx - w / 2},{base} Q{tx},{base - 25} {tx + w / 2},{base} L{tx},{base - h - 40} Z" '
                 f'fill="{["#1f6b48", "#237a52", "#28875b", "#2e9464"][i]}"/>')
    # festoni e palline
    for k, (dy, w) in enumerate(((60, 340), (170, 280), (260, 210), (340, 140))):
        y = ty - 30 - dy
        b.append(f'<path d="M{tx - w / 2 + 10},{y - 30} Q{tx},{y + 15} {tx + w / 2 - 10},{y - 50}" '
                 f'stroke="#f3d36b" stroke-width="5" fill="none"/>')
    balls = ["#e23b4e", "#f3d36b", "#4fa3e0", "#f28cb1", "#ffffff"]
    for _ in range(34):
        yy = r.uniform(ty - 380, ty - 60)
        frac = (ty - 30 - yy) / 430
        half = 190 * (1 - frac) - 15
        xx = tx + r.uniform(-half, half)
        c = r.choice(balls)
        b.append(f'<circle cx="{xx:.0f}" cy="{yy:.0f}" r="{r.choice([8, 10, 12])}" fill="{c}"/>'
                 f'<circle cx="{xx - 3:.0f}" cy="{yy - 3:.0f}" r="3" fill="#fff" opacity=".7"/>')
    for _ in range(40):  # lucine
        yy = r.uniform(ty - 400, ty - 50)
        frac = (ty - 30 - yy) / 430
        half = 190 * (1 - frac) - 10
        xx = tx + r.uniform(-half, half)
        b.append(f'<circle cx="{xx:.0f}" cy="{yy:.0f}" r="9" fill="#fff3a6" opacity=".35"/>'
                 f'<circle cx="{xx:.0f}" cy="{yy:.0f}" r="3.5" fill="#fff8d0"/>')
    sy = ty - 30 - 290 - 170
    star = " ".join(f"{tx + math.cos(math.radians(-90 + i * 36)) * (34 if i % 2 == 0 else 14):.0f},"
                    f"{sy + math.sin(math.radians(-90 + i * 36)) * (34 if i % 2 == 0 else 14):.0f}" for i in range(10))
    b.append(f'<circle cx="{tx}" cy="{sy}" r="80" fill="url(#stella-glow)"/><polygon points="{star}" fill="#ffd84a"/>')
    # regali
    for (x, w, h, c, rib) in ((tx - 170, 90, 70, "#e23b4e", "#f3d36b"), (tx - 70, 70, 55, "#4fa3e0", "#fff"),
                              (tx + 60, 100, 80, "#f3d36b", "#e23b4e"), (tx + 170, 70, 60, "#7fcf8f", "#e23b4e")):
        y = ty + 20 - h
        b.append(f'<rect x="{x - w / 2}" y="{y}" width="{w}" height="{h}" rx="4" fill="{c}"/>'
                 f'<rect x="{x - 6}" y="{y}" width="12" height="{h}" fill="{rib}"/>'
                 f'<rect x="{x - w / 2}" y="{y + h / 2 - 6}" width="{w}" height="12" fill="{rib}"/>'
                 f'<path d="M{x},{y} q-22,-24 -30,-4 q10,10 30,4 q22,-24 30,-4 q-10,10 -30,4" fill="{rib}"/>')
    vd, vb = vignette("vign", "#050b1f", .35)
    defs.append(vd)
    b.append(vb)
    return svg("\n".join(b), "".join(defs))


# ----------------------------------------------------------------------------------------------- mare
def mare():
    r = random.Random(3)
    defs = [
        '<linearGradient id="cielo" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8fd0fb"/>'
        '<stop offset=".75" stop-color="#d6efff"/><stop offset="1" stop-color="#ffe9cc"/></linearGradient>',
        '<linearGradient id="acqua" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4fb3d9"/>'
        '<stop offset="1" stop-color="#2a86b5"/></linearGradient>',
        '<linearGradient id="sabbia" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f7e2b5"/>'
        '<stop offset="1" stop-color="#e9c98e"/></linearGradient>',
        '<radialGradient id="sole" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#fffbe6"/>'
        '<stop offset=".3" stop-color="#fff0b0" stop-opacity=".8"/><stop offset="1" stop-color="#fff0b0" '
        'stop-opacity="0"/></radialGradient>',
    ]
    b = ['<rect width="1920" height="1080" fill="url(#cielo)"/>',
         '<circle cx="1420" cy="260" r="240" fill="url(#sole)"/><circle cx="1420" cy="260" r="70" fill="#fff6cf"/>']
    for (cx, cy, s) in ((300, 180, 1.2), (760, 120, .8), (1720, 140, 1)):
        b.append(f'<g fill="#fff" opacity=".9" transform="translate({cx},{cy}) scale({s})">'
                 '<ellipse cx="0" cy="0" rx="80" ry="26"/><ellipse cx="44" cy="-18" rx="50" ry="32"/>'
                 '<ellipse cx="-44" cy="-8" rx="40" ry="22"/></g>')
    b.append('<rect y="560" width="1920" height="300" fill="url(#acqua)"/>')
    b.append('<rect y="556" width="1920" height="6" fill="#bfe6f5" opacity=".8"/>')
    for _ in range(90):
        x, y = r.uniform(0, 1920), r.uniform(575, 830)
        w = r.uniform(20, 90) * (y - 540) / 300
        b.append(f'<line x1="{x:.0f}" y1="{y:.0f}" x2="{x + w:.0f}" y2="{y:.0f}" stroke="#e6f7ff" '
                 f'stroke-width="3" stroke-linecap="round" opacity="{r.uniform(.3, .8):.2f}"/>')
    for k in range(12):  # riflesso del sole
        y = 580 + k * 20
        w = 120 - k * 6
        b.append(f'<line x1="{1420 - w / 2}" y1="{y}" x2="{1420 + w / 2}" y2="{y}" stroke="#fff8d6" '
                 f'stroke-width="5" stroke-linecap="round" opacity=".7"/>')
    # barca a vela lontana
    b.append('<path d="M500,600 L560,600 L548,612 L512,612 Z" fill="#fff"/><path d="M530,598 L530,540 L560,596 Z" '
             'fill="#fff"/><path d="M528,598 L528,552 L505,596 Z" fill="#ffe0e8"/>')
    # spiaggia con schiuma
    d = "M0,860 " + " ".join(f"Q{x + 60},{850 + 14 * math.sin(x / 90)} {x + 120},{860}" for x in range(0, 1920, 120))
    b.append(f'<path d="{d} L1920,1080 L0,1080 Z" fill="url(#sabbia)"/>')
    b.append(f'<path d="{d}" stroke="#ffffff" stroke-width="10" fill="none" opacity=".85"/>')
    for _ in range(14):
        x, y = r.uniform(0, 1920), r.uniform(940, 1060)
        if abs(x - 960) < 220:
            continue
        b.append(f'<path d="M{x:.0f},{y:.0f} a14,14 0 0,1 28,0 z" fill="{r.choice(["#f7c1c9", "#fde3c1", "#ffffff"])}"/>'
                 f'<path d="M{x + 14:.0f},{y:.0f} l-8,-12 M{x + 14:.0f},{y:.0f} l0,-14 M{x + 14:.0f},{y:.0f} l8,-12" '
                 f'stroke="#d9a3a9" stroke-width="2"/>')
    # palma a destra
    b.append('<path d="M1700,1080 Q1690,880 1760,640 L1782,646 Q1720,880 1735,1080 Z" fill="#9a6b45"/>')
    for k in range(8):
        b.append(f'<line x1="{1708 + k * 6}" y1="{1040 - k * 50}" x2="{1736 + k * 5}" y2="{1044 - k * 50}" '
                 f'stroke="#7c5233" stroke-width="3"/>')
    for a in (-160, -125, -90, -55, -20, 15, 200):
        ang = math.radians(a)
        x2, y2 = 1772 + math.cos(ang) * 240, 640 + math.sin(ang) * 120 + 70
        b.append(f'<path d="M1772,640 Q{1772 + math.cos(ang) * 130:.0f},{640 + math.sin(ang) * 140 - 40:.0f} '
                 f'{x2:.0f},{y2:.0f} Q{1772 + math.cos(ang) * 110:.0f},{640 + math.sin(ang) * 80 - 10:.0f} 1772,648 Z" '
                 f'fill="#3f9a5a"/>')
    b.append('<circle cx="1760" cy="660" r="16" fill="#6b4a2e"/><circle cx="1786" cy="664" r="15" fill="#6b4a2e"/>')
    # ombrellone a sinistra
    b.append('<line x1="300" y1="1060" x2="340" y2="800" stroke="#8a6a50" stroke-width="10"/>')
    b.append('<path d="M180,820 Q340,700 500,800 Z" fill="#f28c8c"/>'
             '<path d="M260,790 Q340,705 420,785 L380,800 Q340,730 300,800 Z" fill="#fff"/>')
    vd, vb = vignette("vign", "#0a3550", .2)
    defs.append(vd)
    b.append(vb)
    return svg("\n".join(b), "".join(defs))


# ----------------------------------------------------------------------------------------------- circuito
def circuito():
    """La casa di sofIA: un circuito stampato scuro, piste che si illuminano, chip ai lati. Centro sgombro."""
    r = random.Random(42)
    defs = [
        '<radialGradient id="pcb" cx="50%" cy="45%" r="80%"><stop offset="0" stop-color="#10324a"/>'
        '<stop offset="1" stop-color="#061623"/></radialGradient>',
        '<filter id="bagliore" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="4" '
        'result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>',
        '<radialGradient id="alone" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#3ff0d0" '
        'stop-opacity=".18"/><stop offset="1" stop-color="#3ff0d0" stop-opacity="0"/></radialGradient>',
        '<pattern id="griglia" width="40" height="40" patternUnits="userSpaceOnUse">'
        '<path d="M40,0 H0 V40" fill="none" stroke="#1b4a63" stroke-width="1" opacity=".35"/></pattern>',
    ]
    b = ['<rect width="1920" height="1080" fill="url(#pcb)"/>',
         '<rect width="1920" height="1080" fill="url(#griglia)"/>',
         '<ellipse cx="960" cy="560" rx="560" ry="460" fill="url(#alone)"/>']
    G = 40
    free = lambda x, y: not (620 < x < 1300 and 60 < y < 1080)  # dove sta sofIA: niente piste
    colors = ["#2fd9c0", "#2fd9c0", "#4fb8ff", "#9b7bff"]
    traces, vias = [], []
    for _ in range(95):
        x, y = r.randrange(0, 1920 // G) * G, r.randrange(0, 1080 // G) * G
        if not free(x, y):
            continue
        pts = [(x, y)]
        dx, dy = r.choice([(1, 0), (-1, 0), (0, 1), (0, -1)])
        for _ in range(r.randint(3, 7)):
            n = r.randint(2, 7)
            nx, ny = x + dx * n * G, y + dy * n * G
            if not (0 <= nx <= 1920 and 0 <= ny <= 1080) or not free(nx, ny):
                break
            x, y = nx, ny
            pts.append((x, y))
            # curva a 45° o a 90°
            if dx and r.random() < .5:
                k = r.randint(1, 3)
                sy = r.choice([-1, 1])
                nx, ny = x + dx * k * G, y + sy * k * G
                if 0 <= ny <= 1080 and free(nx, ny):
                    x, y = nx, ny
                    pts.append((x, y))
            dx, dy = (0, r.choice([-1, 1])) if dx else (r.choice([-1, 1]), 0)
        if len(pts) < 2:
            continue
        c = r.choice(colors)
        traces.append((pts, c))
        vias += [(pts[0], c), (pts[-1], c)]
    for pts, c in traces:
        d = "M" + " L".join(f"{x},{y}" for x, y in pts)
        b.append(f'<path d="{d}" stroke="#0d2a3b" stroke-width="10" fill="none" stroke-linejoin="round"/>')
        b.append(f'<path d="{d}" stroke="{c}" stroke-width="3" fill="none" stroke-linejoin="round" '
                 f'opacity="{r.uniform(.45, .9):.2f}" filter="url(#bagliore)"/>')
    for (x, y), c in vias:
        b.append(f'<circle cx="{x}" cy="{y}" r="9" fill="#d9b25a"/><circle cx="{x}" cy="{y}" r="4" fill="#061623"/>'
                 f'<circle cx="{x}" cy="{y}" r="14" fill="{c}" opacity=".15"/>')

    def chip(x, y, w, h, label, pins=True):
        g = [f'<rect x="{x - 8}" y="{y - 8}" width="{w + 16}" height="{h + 16}" rx="8" fill="#3ff0d0" opacity=".08"/>']
        if pins:
            for px in range(x + 14, x + w - 6, 22):
                g.append(f'<rect x="{px}" y="{y - 14}" width="8" height="16" fill="#d9b25a"/>'
                         f'<rect x="{px}" y="{y + h - 2}" width="8" height="16" fill="#d9b25a"/>')
            for py in range(y + 14, y + h - 6, 22):
                g.append(f'<rect x="{x - 14}" y="{py}" width="16" height="8" fill="#d9b25a"/>'
                         f'<rect x="{x + w - 2}" y="{py}" width="16" height="8" fill="#d9b25a"/>')
        g.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="6" fill="#1a1f29" stroke="#2c3646" stroke-width="3"/>')
        g.append(f'<circle cx="{x + 14}" cy="{y + 14}" r="5" fill="#2c3646"/>')
        g.append(f'<text x="{x + w / 2}" y="{y + h / 2 + 8}" font-family="monospace" font-size="22" fill="#6fd8c8" '
                 f'text-anchor="middle" opacity=".8">{label}</text>')
        return "".join(g)

    b.append(chip(150, 200, 260, 260, "sofIA"))
    b.append(chip(1560, 640, 220, 160, "NPU-01"))
    b.append(chip(1530, 170, 170, 110, "RAM 16G"))
    b.append(chip(220, 760, 180, 120, "AUDIO"))
    # condensatori, resistenze e LED
    for x, y in ((520, 140), (560, 140), (1380, 880), (1420, 880), (90, 600)):
        b.append(f'<circle cx="{x}" cy="{y}" r="18" fill="#2a3a52" stroke="#9aa9c4" stroke-width="3"/>'
                 f'<path d="M{x - 10},{y - 4} h20" stroke="#9aa9c4" stroke-width="3"/>')
    for x, y in ((480, 520), (1370, 420), (1760, 980), (460, 980)):
        b.append(f'<rect x="{x}" y="{y}" width="56" height="18" rx="9" fill="#c9a77a"/>' +
                 "".join(f'<rect x="{x + 12 + k * 10}" y="{y}" width="5" height="18" fill="{c}"/>'
                         for k, c in enumerate(["#e2574c", "#7a4ad9", "#1b1b1b"])))
    for x, y, c in ((560, 1020, "#ff5d8f"), (1360, 120, "#3ff0d0"), (1840, 520, "#ffd84a"), (60, 420, "#4fb8ff")):
        b.append(f'<circle cx="{x}" cy="{y}" r="26" fill="{c}" opacity=".25"/><circle cx="{x}" cy="{y}" r="9" fill="{c}"/>')
    vd, vb = vignette("vign", "#000", .45)
    defs.append(vd)
    b.append(vb)
    return svg("\n".join(b), "".join(defs))


for name, fn in (("stanza", stanza), ("bosco", bosco), ("natale", natale), ("mare", mare), ("circuito", circuito)):
    (OUT / f"{name}.svg").write_text(fn(), encoding="utf-8")
    print(name, len((OUT / f"{name}.svg").read_text()) // 1024, "KB")
