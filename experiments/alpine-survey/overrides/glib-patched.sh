# GLib without stubs: two patches here, and libffi from overrides/libffi.sh.
. /survey/overrides/glib.sh
prepare() {
    default_prepare
    patch -p1 -i /survey/overrides/glib-no-fork.patch
    patch -p1 -i /survey/overrides/glib-callbacks.patch
}
export CFLAGS="$CFLAGS -mgc" # glib-callbacks.patch asks a function pointer for its type
