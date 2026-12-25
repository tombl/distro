# Runs under the bash being measured (compute, subst, pipe, spawn) or drives the git being measured.
w_compute() { # a script that never forks: functions, parameter expansion, arrays, arithmetic, [[ ]], case, printf -v, read
  local -A cnt=(); local -a out=(); local i line w s=0 h
  fib() { if (( $1 < 2 )); then r=$1; else local a; fib $(($1-1)); a=$r; fib $(($1-2)); r=$((a+r)); fi; }
  fib 15
  for ((i=0;i<4;i++)); do while IFS=' ;,(){}*' read -r -a line; do for w in "${line[@]}"; do
    case $w in ''|[0-9]*) continue;; str*) w=${w#str};; *_t) w=${w%_t};; esac
    [[ $w =~ ^[a-z_]+$ ]] || continue; cnt[$w]=$((${cnt[$w]:-0}+1)); done; done < /b/text.c; done
  for w in "${!cnt[@]}"; do h=${w//[aeiou]/}; s=$((s+cnt[$w]*${#h})); printf -v h '%-20s %6d' "${w^^}" "${cnt[$w]}"; out+=("$h"); done
  [[ $s -gt 0 && ${#out[@]} -gt 10 ]]; }
w_subst() { local i x n=0; for ((i=0;i<200;i++)); do x=$(echo "$i"); n=$((n+x)); done; [[ $n == 19900 ]]; }
w_pipe() { local i n; for ((i=0;i<60;i++)); do n=$(printf '%s\n' a b c | while read -r l; do echo "$l$l"; done | busybox wc -l); done; [[ $n == *3 ]]; }
w_spawn() { local i; for ((i=0;i<200;i++)); do /b/true; done; }
w_configure() { cd /tmp && rm -rf zlib-* && busybox tar xzf /b/zlib.tar.gz && cd zlib-* && "$BASH" ./configure --static > /tmp/c.log 2>&1 && [[ -s Makefile ]] && busybox grep -q '^CFLAGS=.*-O3' Makefile; }
w_gstatus() { cd /b/repo; local i; for i in 1 2 3 4 5; do git status --porcelain > /tmp/o || return; done; }
w_glog() { cd /b/repo; git log -p -n 250 > /tmp/o && [[ -s /tmp/o ]]; }
w_glogall() { cd /b/repo; git log --stat -n 400 -- src > /tmp/o && [[ -s /tmp/o ]]; }
w_ggrep() { cd /b/repo; git grep -n 'pthread_[a-z]*lock' > /tmp/o && [[ -s /tmp/o ]]; }
w_gblame() { cd /b/repo; git blame src/malloc/mallocng/malloc.c > /tmp/o && git blame src/stdio/vfprintf.c > /tmp/o && [[ -s /tmp/o ]]; }
w_gfsck() { cd /b/repo; git fsck --full > /tmp/o 2>&1; }
w_grepack() { cd /b/repo; git -c pack.threads=1 repack -adfq --depth=20 --window=5; }
w_gclone() { cd /tmp; rm -rf c; git clone -q --no-local /b/repo c 2>/tmp/o && [[ -f c/COPYRIGHT ]] || { busybox cat /tmp/o; false; }; }
w_gcommit() { cd /tmp; rm -rf r; mkdir r; cd r; git init -q . ; local i; for ((i=0;i<20;i++)); do echo "$i" > "f$i"; git add . && git commit -qm "c$i" || return; done; }
w_gcommitnd() { local GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_1=maintenance.autoDetach GIT_CONFIG_VALUE_1=false; export GIT_CONFIG_COUNT GIT_CONFIG_KEY_1 GIT_CONFIG_VALUE_1; w_gcommit; }
mkdir -p /root /tmp; export HOME=/root GIT_AUTHOR_NAME=T GIT_AUTHOR_EMAIL=t@e GIT_COMMITTER_NAME=T GIT_COMMITTER_EMAIL=t@e GIT_PAGER=cat GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0='*'
for ((k=1;k<=ITERS;k++)); do echo "@B $k"; ( : ) ; w_$W; echo "@E $k $?"; cd /; done
