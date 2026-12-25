import hashlib, json
d = {}
for i in range(60000):
    d["k%d" % (i % 5000)] = d.get("k%d" % (i % 5000), 0) + i * i % 97
s = json.dumps(sorted(d.items()))
for i in range(300):
    s2 = hashlib.sha256((s[:2000] + str(i)).encode()).hexdigest()
print(len(s), s2, sum(v for _, v in json.loads(s)))
