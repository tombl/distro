// SPDX-License-Identifier: MIT
#include <cstdio>
#include <stdexcept>
#include <string>

struct Guard {
  int &count;
  ~Guard() { ++count; }
};

[[gnu::noinline]] void raise(int &count) {
  Guard cleanup{count};
  throw std::runtime_error(std::string("caught ") + "runtime_error");
}

int main() {
  int count = 0;
  try {
    raise(count);
    return 1;
  } catch (const std::runtime_error &error) {
    if (std::string(error.what()) != "caught runtime_error" || count != 1) return 2;
    auto *out = std::fopen("/out", "w");
    if (!out) return 3;
    std::fprintf(out, "%s; destructors=%d\n", error.what(), count);
    return std::fclose(out) != 0;
  } catch (...) {
    return 4;
  }
}
