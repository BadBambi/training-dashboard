#!/usr/bin/env python3
"""Build the dashboard for your Worker.

Reads config.json (or config.example.json if you haven't made one yet) and writes:
  worker/public/   the page, icons, manifest and service worker
  worker/seed.sql  your config, loaded into D1 with wrangler (see README)
"""
import json, os, shutil, sys

here = os.path.dirname(os.path.abspath(__file__))
cfg_path = os.path.join(here, 'config.json')
if not os.path.exists(cfg_path):
    cfg_path = os.path.join(here, 'config.example.json')
    print('No config.json yet, using config.example.json', file=sys.stderr)
cfg = json.load(open(cfg_path))
cfg.pop('_readme', None)

pub = os.path.join(here, 'worker', 'public')
os.makedirs(pub, exist_ok=True)
t = open(os.path.join(here, 'template.html')).read()
live = t.replace('__DATA__', 'null').replace('url(__BG__)', 'url(bg.jpg)')
HEAD = ('<meta name="robots" content="noindex, nofollow">\n'
        '<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">\n'
        '<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n'
        '<meta name="apple-mobile-web-app-capable" content="yes">\n'
        '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n'
        '<meta name="apple-mobile-web-app-title" content="Training">\n'
        '<meta name="theme-color" content="#14171A">\n')
live = live.replace('<meta name="viewport"', HEAD + '<meta name="viewport"', 1)
live = live.replace('</body>', "<script>if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(()=>{});</script>\n</body>", 1)
open(os.path.join(pub, 'index.html'), 'w').write(live)

# Background photo: optional. Put your own background.jpg next to this file.
bg = os.path.join(here, 'background.jpg')
if os.path.exists(bg):
    shutil.copy(bg, os.path.join(pub, 'bg.jpg'))
for f in ('icon-192.png', 'icon-512.png', 'apple-touch-icon.png'):
    shutil.copy(os.path.join(here, 'icons', f), os.path.join(pub, f))
shutil.copy(os.path.join(here, 'sw.js'), os.path.join(pub, 'sw.js'))
open(os.path.join(pub, 'robots.txt'), 'w').write('User-agent: *\nDisallow: /\n')
open(os.path.join(pub, 'manifest.webmanifest'), 'w').write(json.dumps({
    "name": "Training dashboard", "short_name": "Training", "start_url": "/#today", "scope": "/",
    "display": "standalone", "background_color": "#14171A", "theme_color": "#14171A",
    "icons": [{"src": "/icon-192.png", "sizes": "192x192", "type": "image/png"},
              {"src": "/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"}]}))

q = lambda v: "'" + str(v).replace("'", "''") + "'"
open(os.path.join(here, 'worker', 'seed.sql'), 'w').write(
    "INSERT OR REPLACE INTO config (k,v) VALUES ('static', %s);\n" % q(json.dumps(cfg, ensure_ascii=False)))
print('Built worker/public and worker/seed.sql from', os.path.basename(cfg_path))
