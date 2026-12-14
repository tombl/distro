#include <stdexcept>
#include <vector>

extern "C" int zig_cpp_smoke() {
  const std::vector<int> values{42};
  try {
    return values.at(1);
  } catch (const std::out_of_range &) {
    return values.at(0);
  }
}
