/* The library's default mode: one passing and one failing test, reported as such.
   LIBS: -lcheck -lm */
#include <check.h>
START_TEST(good) { ck_assert_int_eq(2 + 2, 4); } END_TEST
START_TEST(bad) { ck_assert_str_eq("a", "b"); } END_TEST
int main(void) {
  Suite *s = suite_create("s"); TCase *t = tcase_create("t"); tcase_add_test(t, good); tcase_add_test(t, bad); suite_add_tcase(s, t);
  SRunner *r = srunner_create(s); srunner_run_all(r, CK_NORMAL);
  return srunner_ntests_run(r) == 2 && srunner_ntests_failed(r) == 1 ? 0 : 1;
}
