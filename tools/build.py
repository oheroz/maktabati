#!/usr/bin/env python3
"""Assemble every Maktabati build from one source, so nothing is edited by hand twice.

Source of truth:   update/app/  (index.html, intro.mp3, lib/, fonts/)  and  update/manifest.json (version, notes)
Generated from it: docs/index.html  (web head inserted, window.MK_WEB set to the version)
                   docs/lib/*, docs/fonts/*, docs/intro.mp3 (copied)
                   docs/sw.js       (cache name changes whenever any cached file changes)
                   docs/version.json
                   update/manifest.json "files" (sha256 of each file the desktop app downloads)

  python3 tools/build.py            write everything
  python3 tools/build.py --check    change nothing; exit 1 and list what is out of date
  python3 tools/build.py --version 1.13.0 --notes "..."   set the version first, then write
"""
import argparse, hashlib, json, os, re, sys
sys.dont_write_bytecode = True

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, 'update', 'app')
DOCS = os.path.join(ROOT, 'docs')
MANIFEST = os.path.join(ROOT, 'update', 'manifest.json')
APP_FILES = ['index.html', 'classic/index.html', 'intro.mp3', 'lib/pdf.min.js', 'lib/pdf.worker.min.js', 'lib/pdf-lib.min.js'] + \
    sorted('fonts/' + f for f in os.listdir(os.path.join(APP, 'fonts')) if f.endswith('.woff2'))
VERSION_RE = re.compile(r'^\d+\.\d+\.\d+(-beta\.\d+)?$')

WEB_HEAD = '''<meta name="description" content="Maktabati, a PDF reader for students of knowledge. Read, highlight, write notes and save benefits. Your books stay on your device.">
<meta name="theme-color" content="#0e1014">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" type="image/png" sizes="192x192" href="icon-192.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Maktabati">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<script>window.MK_WEB="{version}"</script>
'''
VIEWPORT = '<meta name="viewport" content="width=device-width,initial-scale=1">\n'


def read(p, mode='rb'):
    with open(p, mode, **({} if 'b' in mode else {'encoding': 'utf-8'})) as f:
        return f.read()


def sha(b):
    return hashlib.sha256(b).hexdigest()


def plan(version_arg=None, notes_arg=None):
    """Return {path: bytes} of every generated file as it should be."""
    man = json.loads(read(MANIFEST, 'r'))
    if version_arg:
        man['version'] = version_arg
    if notes_arg is not None:
        man['notes'] = notes_arg
    v = man['version']
    if not VERSION_RE.match(v):
        sys.exit(f'version "{v}" must look like 1.13.0 or 1.13.0-beta.1')
    out = {}
    src = read(os.path.join(APP, 'index.html'), 'r')
    if src.count(VIEWPORT) != 1:
        sys.exit('update/app/index.html must hold the viewport meta line exactly once')
    if 'window.MK_WEB' in src.split('</head>')[0]:
        sys.exit('update/app/index.html must not set window.MK_WEB; the web head is added here')
    web = src.replace(VIEWPORT, VIEWPORT + WEB_HEAD.format(version=v), 1)
    out[os.path.join(DOCS, 'index.html')] = web.encode('utf-8')
    # the preserved previous version (Settings > Previous version) gets the same web head, one folder up
    csrc = read(os.path.join(APP, 'classic', 'index.html'), 'r')
    if csrc.count(VIEWPORT) != 1:
        sys.exit('update/app/classic/index.html must hold the viewport meta line exactly once')
    chead = WEB_HEAD.format(version=v).replace('href="manifest', 'href="../manifest').replace('href="icon', 'href="../icon').replace('href="apple', 'href="../apple')
    out[os.path.join(DOCS, 'classic', 'index.html')] = csrc.replace(VIEWPORT, VIEWPORT + chead, 1).encode('utf-8')
    for rel in APP_FILES:
        if rel in ('index.html', 'classic/index.html'):
            continue
        out[os.path.join(DOCS, rel)] = read(os.path.join(APP, rel))
    man['files'] = {rel: sha(read(os.path.join(APP, rel))) for rel in APP_FILES}
    out[MANIFEST] = (json.dumps(man, ensure_ascii=False, indent=1) + '\n').encode('utf-8')
    ver = {'version': v, 'notes': man.get('notes', '')}
    out[os.path.join(DOCS, 'version.json')] = (json.dumps(ver, ensure_ascii=False) + '\n').encode('utf-8')
    # the service worker's cache name must change whenever any file it caches changes
    sw_path = os.path.join(DOCS, 'sw.js')
    sw = read(sw_path, 'r')
    shell = json.loads(re.search(r'const SHELL=(\[.*?\]);', sw).group(1))
    h = hashlib.sha256()
    for rel in shell:
        rel = 'index.html' if rel == './' else rel
        p = os.path.join(DOCS, rel)
        h.update(rel.encode() + b'\0' + (out[p] if p in out else read(p)))
    sw_new, n = re.subn(r'const CACHE="[^"]*"', f'const CACHE="maktabati-{v}-{h.hexdigest()[:10]}"', sw, count=1)
    if n != 1:
        sys.exit('docs/sw.js: CACHE line not found')
    out[sw_path] = sw_new.encode('utf-8')
    return v, out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--version')
    ap.add_argument('--notes')
    a = ap.parse_args()
    if a.check and (a.version or a.notes is not None):
        sys.exit('--check cannot be combined with --version or --notes')
    v, out = plan(a.version, a.notes)
    stale = [p for p, b in out.items() if not os.path.exists(p) or read(p) != b]
    if a.check:
        if stale:
            print('Out of date (run python3 tools/build.py):')
            for p in stale:
                print('  ' + os.path.relpath(p, ROOT))
            sys.exit(1)
        print(f'All builds match update/app for {v}.')
        return
    for p in stale:
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = p + '.tmp'
        with open(tmp, 'wb') as f:
            f.write(out[p])
        os.replace(tmp, p)
        print('wrote ' + os.path.relpath(p, ROOT))
    print(f'Maktabati {v}: ' + ('up to date' if not stale else f'{len(stale)} file(s) written'))


if __name__ == '__main__':
    main()
