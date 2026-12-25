set pagination off
echo lock byte\n
x/1xb 0x7fa70dc0b0ad
echo outer object (being destroyed)\n
x/14xg 0x7fa64a247180
echo inner object (being destroyed inside it)\n
x/14xg 0x7fa63699eb80
echo map entry\n
x/4xg 0x7fa6ab549f50
