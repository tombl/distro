#!/usr/bin/env bash
# Carries the lexer move across LLVM branch points, as at each release update.
set -u
git mv lld/ELF/ScriptLexer.cpp lld/Common/ && git mv lld/ELF/ScriptLexer.h lld/include/lld/Common/ && python3 /home/user/workspace/repo/.amp/in/orb-backup/move20.py && git add -A lld && git commit -qm move20 || exit 1
git show --stat --format=%h HEAD
M=$(git rev-parse HEAD) PREV=28507ac62928
for t in 21:91ee01fda8b8 22:9f7af2897280 23:f0777c1f997c main:tmp-upstream-main; do
 git checkout -q --detach ${t#*:} || exit 1
 echo "=== LLVM ${t%%:*}"; git log --format='   crossed %h %cs %s' $PREV..${t#*:} -- lld/ELF/ScriptLexer.cpp lld/ELF/ScriptLexer.h; echo "   ScriptParser.cpp commits: $(git log --format=%h $PREV..${t#*:} -- lld/ELF/ScriptParser.cpp | wc -l)"; PREV=${t#*:}
 if git cherry-pick $M >/tmp/cp.log 2>&1; then echo "   clean"; M=$(git rev-parse HEAD); else grep CONFLICT /tmp/cp.log; git diff | head -150; exit; fi
done
