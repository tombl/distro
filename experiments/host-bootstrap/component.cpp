// SPDX-License-Identifier: MIT
#include "clang/Driver/Types.h"
#include "llvm/Demangle/Demangle.h"
#include <cstdio>
#include <string>

int main() {
  using namespace clang::driver::types;
  std::string name = getTypeName(TY_CXX);
  const auto text = llvm::demangle("_Z3fooi");
  if (name != "c++" || text != "foo(int)") return 1;
  auto *out = std::fopen("/out","w");
  if (!out) return 2;
  std::fprintf(out, "%s %s\n", name.c_str(), text.c_str());
  return std::fclose(out) != 0;
}
