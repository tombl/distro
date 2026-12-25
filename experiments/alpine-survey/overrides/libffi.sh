# A backend without JavaScript. See libffi_table.py.
prepare() { default_prepare; python3 -I /survey/overrides/libffi_table.py > src/wasm/ffi.c; echo "#include <ffi.h>" > src/closures.c; }
build() { ./configure --build=$CBUILD --host=$CHOST --prefix=/usr --disable-multi-os-directory --disable-docs --disable-shared --enable-static; make; }
