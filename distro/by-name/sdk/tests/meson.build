project('sdk_hello', 'c', 'cpp')
# Two libraries that need each other. Meson puts such links between --start-group
# and --end-group.
greeting = static_library('greeting', 'greeting.c')
name = static_library('name', 'name.c')
executable('hello-meson', 'hello.c')
executable('hello-meson-libraries', 'hello-libraries.c', link_with: [greeting, name])
executable('hello-meson-cxx', 'hello.cc')
