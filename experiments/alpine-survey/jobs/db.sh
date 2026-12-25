printf 'k1\nv1\nk2\nv2\n' | db_load -T -t btree x.db; db_dump -p x.db | grep v2; db_verify x.db
