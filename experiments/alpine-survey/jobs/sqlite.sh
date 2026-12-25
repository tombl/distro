printf 'create table t(a,b);\nwith recursive c(x) as (select 1 union all select x+1 from c where x<1000) insert into t select x, x*x from c;\ncreate index i on t(b);\n' | sqlite3 f.db
test "$(sqlite3 f.db 'select sum(a), max(b) from t; pragma integrity_check')" = "$(printf '500500|1000000\nok')"
