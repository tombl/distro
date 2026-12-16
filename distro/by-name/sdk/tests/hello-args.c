#include <stdio.h>
#include <string.h>

int main(int argc, char **argv, char **envp) {
  if (argc != 2 || argv[2] != NULL)
    return 1;
  for (; *envp; ++envp) {
    if (strcmp(*envp, "SDK_GREETING=hello") == 0) {
      printf("hello %s\n", argv[1]);
      return 0;
    }
  }
  return 1;
}
