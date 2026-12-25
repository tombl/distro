printf abc > a; test "$(xxhsum -H1 a | cut -d' ' -f1)" = 44bc2cf5ad770999; xxhsum a > s; xxhsum -c s
