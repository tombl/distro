mkdir d; seq 1000 > d/a; ln -s a d/l; find d | cpio -o -H newc > x.cpio; mkdir o; cd o; cpio -id < ../x.cpio; cmp d/a ../d/a; test "$(readlink d/l)" = a
