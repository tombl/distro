touch f; setfacl -m u:1234:rw f; getfacl f | grep user:1234:rw-; setfacl -b f; ! getfacl f | grep 1234
