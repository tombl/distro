#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

int main() {
  std::vector<std::string> words{"C++", "from", "hello"};
  std::reverse(words.begin(), words.end());

  // Throw through libc++ and leave the handler before printing the result.
  try {
    (void)words.at(words.size());
    return 1;
  } catch (const std::out_of_range &) {
  }
  std::cout << words[0] << ' ' << words[1] << ' ' << words[2] << std::endl;
  return 0;
}
