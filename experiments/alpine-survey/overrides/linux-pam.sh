build() { abuild-meson -Dexamples=false -Ddocs=disabled . build; meson compile -C build; }
