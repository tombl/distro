printf '{"b":[1,2.5,true,null],"a":"x"}' > f.json; json-glib-validate f.json; json-glib-format -p f.json | tee out; test "$(tr -d ' \n' < out)" = '{"b":[1,2.5,true,null],"a":"x"}'
