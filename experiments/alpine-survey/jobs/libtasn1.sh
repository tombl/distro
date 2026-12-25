printf 'T { } DEFINITIONS EXPLICIT TAGS ::= BEGIN P ::= SEQUENCE { a INTEGER } END\n' > t.asn; echo 'x T.P
a 5' > v.txt; asn1Coding -o x.der t.asn v.txt; asn1Decoding t.asn x.der T.P | grep 'value:0x05\|value:5'
