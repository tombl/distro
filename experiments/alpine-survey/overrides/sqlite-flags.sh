# Alpine's own build with two of SQLite's documented options: no write-ahead log, no mmap.
export CFLAGS="$CFLAGS -DSQLITE_OMIT_WAL=1 -DSQLITE_MAX_MMAP_SIZE=0"
