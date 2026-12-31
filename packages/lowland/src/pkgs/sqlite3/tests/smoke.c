#include <stdio.h>
#include <sqlite3.h>

static int print_row(void *unused, int columns, char **values, char **names)
{
	(void)unused;
	(void)names;
	for (int i = 0; i < columns; i++)
		printf("%s%s", i ? "|" : "", values[i]);
	printf("\n");
	return 0;
}

int main(void)
{
	sqlite3 *db;
	char *error = NULL;

	if (sqlite3_open("/tmp/smoke.db", &db) != SQLITE_OK) {
		fprintf(stderr, "open failed: %s\n", sqlite3_errmsg(db));
		return 1;
	}
	if (sqlite3_exec(db,
			 "CREATE TABLE t(i);"
			 "INSERT INTO t VALUES(6),(7);"
			 "SELECT sqlite_version(), sum(i) FROM t;",
			 print_row, NULL, &error) != SQLITE_OK) {
		fprintf(stderr, "query failed: %s\n", error);
		return 1;
	}
	return sqlite3_close(db) != SQLITE_OK;
}
