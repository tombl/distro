import re
p="arch/wasm/kernel/process.c"; s=open(p).read()
s=re.sub(r"<<<<<<< HEAD\n\t\twasm_account_user_memory\(\);\n\t\tif \(!wasm_user_call\(\)\)\n=======\n(.*?)>>>>>>> [^\n]*\n", lambda m:"\t\twasm_account_user_memory();\n"+m[1], s, flags=re.S)
s=re.sub(r"<<<<<<< HEAD\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n", lambda m:m[1]+"\n"+m[2], s, flags=re.S)
open(p,"w").write(s)
p="arch/wasm/kernel/signal.c"; s=open(p).read()
s=re.sub(r"<<<<<<< HEAD\n.*?>>>>>>> [^\n]*\n","#include <asm/globals.h>\n#include <asm/remote_vm.h>\n#include <asm/user_mode.h>\n",s,flags=re.S); open(p,"w").write(s)
