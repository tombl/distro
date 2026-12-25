test "$(printf abc | nettle-hash -a sha256 | tr -d ' \n' | cut -c1-16)" = ba7816bf8f01cfea; nettle-pbkdf2 -i 1000 -l 16 salt < /dev/null
