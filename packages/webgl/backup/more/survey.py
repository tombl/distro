import re, sys, xml.etree.ElementTree as ET
reg = ET.parse(sys.argv[1]).getroot(); em = sys.argv[2]
cmds = {c.find('proto/name').text: c for c in reg.find('commands')}
want = []
for f in reg.findall('feature'):
    if f.get('api') == 'gles2' and f.get('number') in ('2.0', '3.0'):
        for r in f.findall('require'):
            want += [c.get('name') for c in r.findall('command') if c.get('name') not in want]
src = ''.join(open(f'{em}/src/lib/{n}').read() for n in ('libwebgl.js', 'libwebgl2.js'))
have = set(re.findall(r"^\s*'?(gl[A-Z]\w*)'?\s*:", src, re.M))
print('GLES 2.0+3.0 commands', len(want))
print('missing in emscripten', [w for w in want if w not in have])
lens = {}
for w in want:
    c = cmds[w]; ret = ''.join(c.find('proto').itertext())
    ps = [(''.join(p.itertext()), p.get('len')) for p in c.findall('param')]
    if any('*' in t for t, _ in ps) or not ret.startswith('void '):
        print(('R ' if not ret.startswith('void ') else '  ') + w, [(t, l) for t, l in ps if '*' in t])
