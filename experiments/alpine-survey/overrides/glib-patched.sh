# GLib without stubs: overrides/glib-no-fork.patch, and libffi from overrides/libffi.sh.
. /survey/overrides/glib.sh
prepare() { default_prepare; patch -p1 -i /survey/overrides/glib-no-fork.patch; }
