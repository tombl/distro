/* SPDX-License-Identifier: MIT */

/* Transactions that read tens of megabytes.
 *
 * large lookups DIR: reads and tries to add each of many records in one
 * transaction, while a cursor stays where it is.
 * large held DIR: keeps every value that a transaction returns, and compares them
 * all at its end.
 * large leaks DIR: dumps, scans and copies large values, several times over, and
 * fails if that takes more and more memory.
 * large turns DIR: writes the numbers it reads to a database that another
 * process writes to as well, and prints the sum of all numbers after each. */

#include <fcntl.h>
#include <lmdb.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define CHECK(call)                                                            \
	do {                                                                   \
		int result = call;                                             \
		if (result) {                                                  \
			fprintf(stderr, "%s: %s\n", #call, mdb_strerror(result)); \
			exit(1);                                               \
		}                                                              \
	} while (0)

static MDB_env *env;

static void fail(const char *what)
{
	fprintf(stderr, "%s\n", what);
	exit(1);
}

static void open_env(const char *dir, unsigned flags, mdb_size_t size)
{
	CHECK(mdb_env_create(&env));
	CHECK(mdb_env_set_mapsize(env, size));
	CHECK(mdb_env_open(env, dir, flags, 0600));
}

/* COUNT records of SIZE bytes, whose first bytes are the key. */
static MDB_dbi fill(int count, size_t size)
{
	char *value = calloc(1, size);
	MDB_txn *txn;
	MDB_dbi dbi;

	CHECK(mdb_txn_begin(env, NULL, 0, &txn));
	CHECK(mdb_dbi_open(txn, NULL, MDB_INTEGERKEY, &dbi));
	for (int i = 0; i < count; i++) {
		MDB_val key = { sizeof(i), &i }, data = { size, value };

		memcpy(value, &i, sizeof(i));
		CHECK(mdb_put(txn, dbi, &key, &data, MDB_APPEND));
	}
	CHECK(mdb_txn_commit(txn));
	free(value);
	return dbi;
}

static int number(const MDB_val *value)
{
	int i;

	memcpy(&i, value->mv_data, sizeof(i));
	return i;
}

static int scan(MDB_txn *txn, MDB_dbi dbi)
{
	MDB_cursor *cursor;
	MDB_val key, data;
	int count = 0, error;

	CHECK(mdb_cursor_open(txn, dbi, &cursor));
	while (!(error = mdb_cursor_get(cursor, &key, &data, MDB_NEXT))) {
		if (number(&key) != count || number(&data) != count)
			fail("a scan found the wrong record");
		count++;
	}
	mdb_cursor_close(cursor);
	if (error != MDB_NOTFOUND)
		CHECK(error);
	return count;
}

static void lookups(void)
{
	enum { COUNT = 40000 };
	MDB_dbi dbi = fill(COUNT, 1000);
	MDB_cursor *last, *stale;
	MDB_val key, data;
	MDB_txn *txn;

	CHECK(mdb_txn_begin(env, NULL, 0, &txn));
	CHECK(mdb_cursor_open(txn, dbi, &last));
	/* the second time, the cursor is already there */
	CHECK(mdb_cursor_get(last, &key, &data, MDB_LAST));
	CHECK(mdb_cursor_get(last, &key, &data, MDB_LAST));
	for (int i = 0; i < COUNT - 1000; i++) {
		int other = -1;

		key = (MDB_val){ sizeof(i), &i };
		CHECK(mdb_get(txn, dbi, &key, &data));
		if (number(&data) != i)
			fail("mdb_get() found the wrong record");
		data = (MDB_val){ sizeof(other), &other };
		if (mdb_put(txn, dbi, &key, &data, MDB_NOOVERWRITE) != MDB_KEYEXIST || number(&data) != i)
			fail("mdb_put() did not find the record");
	}
	CHECK(mdb_cursor_get(last, &key, &data, MDB_GET_CURRENT));
	if (number(&key) != COUNT - 1 || number(&data) != COUNT - 1)
		fail("the cursor moved");
	CHECK(mdb_cursor_get(last, &key, &data, MDB_PREV));
	if (number(&key) != COUNT - 2)
		fail("the cursor lost its place");
	CHECK(mdb_txn_commit(txn));

	/* a cursor may be closed after its read-only transaction */
	CHECK(mdb_txn_begin(env, NULL, MDB_RDONLY, &txn));
	CHECK(mdb_cursor_open(txn, dbi, &stale));
	CHECK(mdb_cursor_get(stale, &key, &data, MDB_LAST));
	mdb_txn_abort(txn);
	mdb_cursor_close(stale);
	printf("%d records\n", COUNT);
}

/* The size of this process, in MiB. */
static long memory(void)
{
	long pages = 0;
	FILE *file = fopen("/proc/self/statm", "r");

	if (!file || fscanf(file, "%ld", &pages) != 1)
		fail("/proc/self/statm");
	fclose(file);
	return pages * (sysconf(_SC_PAGESIZE) / 1024) / 1024;
}

static void held(void)
{
	enum { COUNT = 40000, SIZE = 1000 };
	MDB_dbi dbi = fill(COUNT, SIZE);
	const char **values = malloc(COUNT * sizeof(*values));
	char *expected = calloc(1, SIZE);
	MDB_val key, data;
	MDB_txn *txn;
	long before, after;

	CHECK(mdb_txn_begin(env, NULL, MDB_RDONLY, &txn));
	/* jump around, so that pages are used again after many others */
	for (int i = 0; i < COUNT; i++) {
		int id = i * 7919 % COUNT;

		key = (MDB_val){ sizeof(id), &id };
		CHECK(mdb_get(txn, dbi, &key, &data));
		values[id] = data.mv_data;
	}
	for (int i = 0; i < COUNT; i++) {
		memcpy(expected, &i, sizeof(i));
		if (memcmp(values[i], expected, SIZE))
			fail("a value changed before its transaction ended");
	}
	mdb_txn_abort(txn);
	printf("%d values are unchanged\n", COUNT);

	/* the same again fits in the memory that this gave back */
	before = memory();
	for (int round = 0; round < 3; round++) {
		CHECK(mdb_txn_begin(env, NULL, MDB_RDONLY, &txn));
		scan(txn, dbi);
		mdb_txn_abort(txn);
	}
	after = memory();
	printf("the memory is %s\n", after - before < 10 ? "free again" : "lost");
	free(expected);
	free(values);
}

static void leaks(void)
{
	enum { COUNT = 5000 };
	MDB_dbi dbi = fill(COUNT, 5000);
	int null = open("/dev/null", O_WRONLY);
	long before;
	MDB_txn *txn;

	for (int round = 0; round < 12; round++) {
		/* the first ones make the heap grow */
		if (round == 2)
			before = memory();
		CHECK(mdb_env_incr_dumpfd(env, null, 1));
		CHECK(mdb_txn_begin(env, NULL, MDB_RDONLY, &txn));
		if (scan(txn, dbi) != COUNT)
			fail("a scan missed records");
		mdb_txn_abort(txn);
	}
	printf("dumps and scans %s\n", memory() - before < 40 ? "are fine" : "leak");

	for (int round = 0; round < 12; round++) {
		if (round == 2)
			before = memory();
		CHECK(mdb_env_copyfd2(env, null, MDB_CP_COMPACT));
	}
	printf("copies %s\n", memory() - before < 40 ? "are fine" : "leak");
}

static void turns(void)
{
	MDB_envinfo info;
	MDB_val key, data;
	MDB_cursor *cursor;
	MDB_txn *txn;
	MDB_dbi dbi;
	int from, to, error;

	while (scanf("%d %d", &from, &to) == 2) {
again:
		error = mdb_txn_begin(env, NULL, 0, &txn);
		if (error == MDB_MAP_RESIZED) {
			/* the other process made it larger */
			CHECK(mdb_env_set_mapsize(env, 0));
			error = mdb_txn_begin(env, NULL, 0, &txn);
		}
		CHECK(error);
		CHECK(mdb_dbi_open(txn, NULL, 0, &dbi));
		for (int i = from; i < to && !error; i++) {
			key = (MDB_val){ sizeof(i), &i };
			data = (MDB_val){ 1500, NULL };
			error = mdb_put(txn, dbi, &key, &data, MDB_RESERVE);
			if (!error)
				memcpy(data.mv_data, &i, sizeof(i));
		}
		if (error)
			mdb_txn_abort(txn);
		else
			error = mdb_txn_commit(txn);
		if (error == MDB_MAP_FULL) {
			CHECK(mdb_env_info(env, &info));
			CHECK(mdb_env_set_mapsize(env, info.me_mapsize * 2));
			goto again;
		}
		CHECK(error);

		long long sum = 0;
		CHECK(mdb_txn_begin(env, NULL, MDB_RDONLY, &txn));
		CHECK(mdb_cursor_open(txn, dbi, &cursor));
		while (!(error = mdb_cursor_get(cursor, &key, &data, MDB_NEXT)))
			sum += number(&data);
		if (error != MDB_NOTFOUND)
			CHECK(error);
		mdb_cursor_close(cursor);
		mdb_txn_abort(txn);
		printf("%lld\n", sum);
		fflush(stdout);
	}
}

int main(int argc, char **argv)
{
	if (argc != 3)
		return 1;
	if (!strcmp(argv[1], "turns")) {
		open_env(argv[2], MDB_NOLOCK, 1 << 20);
		turns();
	} else {
		open_env(argv[2], 0, (mdb_size_t)1 << 30);
		if (!strcmp(argv[1], "lookups"))
			lookups();
		else if (!strcmp(argv[1], "held"))
			held();
		else if (!strcmp(argv[1], "leaks"))
			leaks();
		else
			return 1;
	}
	mdb_env_close(env);
	return 0;
}
