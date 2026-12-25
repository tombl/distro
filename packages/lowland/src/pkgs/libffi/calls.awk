# Writes the calls that static.c can make, as cases of a switch for each type of
# result. A list of arguments is a number: 1, then two bits for each. 16 of them
# need more than the 32 bits that some versions of awk give %d.

function add(result, n, wide, key, types, values,    comma, t) {
  if (n == 0) {
    printf "  case %.0f: CALL(%s, (%s), (%s))\n", key, result, types == "" ? "void" : types, values
    return
  }
  comma = types == "" ? "" : ", "
  for (t = 0; t < (wide > 0 ? 4 : 1); t++)
    add(result, n - 1, wide - (t > 0), key * 4 + t, types comma type[t],
        values comma member[t] length_of(types))
}
function length_of(types) { return types == "" ? 0 : gsub(/,/, ",", types) + 1 }

BEGIN {
  split("uint32_t uint64_t float double", words, " ")
  split("i I f d", letters, " ")
  for (t = 0; t < 4; t++) { type[t] = words[t + 1]; member[t] = letters[t + 1] }
  split("VOID I32 I64 F32 F64", results, " ")
  most[1] = 9; most[2] = 7 # arguments, when two are wide
  for (r = 1; r <= 5; r++) {
    print "case " results[r] ": switch (key) {"
    for (n = 0; n <= 16; n++)
      add(results[r], n, n <= 4 ? n : n <= most[r] ? 2 : 0, 1, "", "")
    print "} break;"
  }
}
