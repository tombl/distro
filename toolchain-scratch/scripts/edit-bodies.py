import json, subprocess
def body(repo, n):
    return json.loads(subprocess.check_output(['gh','pr','view',str(n),'-R',f'tombl/{repo}','--json','body']))['body'].rstrip()
def save(repo, n, s):
    subprocess.run(['gh','pr','edit',str(n),'-R',f'tombl/{repo}','--body-file','-'], input=s+'\n', text=True, check=True)
MC = 'Use a merge commit, so that the commit distro pins stays valid.'
M = 'https://github.com/tombl/musl/pull/%d'
s = body('musl',18)
if MC not in s: save('musl',18, s + f'\n\n**Merging.** This is the first of four, followed by {M%19}, {M%20} and {M%21}. {MC}')
for n in (19,20,21):
    s = body('musl',n)
    add = '' if 'Use a merge commit' in s else ' ' + MC
    line = f'Once {M%(n-1)} is merged, change the base of this PR to `master` before merging it.'
    if line not in s: save('musl',n, s + f'\n\n**Merging.** {line}{add}')
s = body('busybox',8)
old = '**Lands after** https://github.com/tombl/busybox/pull/7. Use a merge commit: a squash would lose the link to the release, and the next upgrade would conflict everywhere.'
new = '**Merging.** Use a merge commit: a squash would lose the link to the release, and the next upgrade would conflict everywhere. It would also leave the commit distro pins outside `master`.'
assert old in s
s = s.replace(old, new)
o2 = '**Reading order:** the merge, then five small commits.'
assert o2 in s
s = s.replace(o2, o2 + ' The last commit merges `master`, which has the Ctrl-C fix as one commit, and changes no file.')
save('busybox',8,s)
