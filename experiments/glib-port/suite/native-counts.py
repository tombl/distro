import json,re,sys,collections
c=collections.Counter()
for l in open(sys.argv[1]):
    d=json.loads(l); out=d.get('stdout') or ''
    ok=len(re.findall(r'^ok ',out,re.M)); bad=re.findall(r'^not ok .*',out,re.M); bail=re.findall(r'^Bail out!.*',out,re.M)
    c[(d['result'],d['returncode'])]+=1
    if d['returncode'] or bad: print(d['name'].split(':')[-1].strip(),d['result'],d['returncode'],'ok',ok,'bad',len(bad),(bail or bad or [''])[-1][:140])
print(c)
