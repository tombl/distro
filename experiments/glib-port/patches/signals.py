# Makes signals use libffi, in a clean gobject/gsignal.c.
p='gobject/gsignal.c'; s=open(p).read()
b='''  if (c_marshaller == NULL)
    {
      if (builtin_c_marshaller)
'''
assert s.count(b)==1
s=s.replace(b,'''#ifdef __wasm__
  /* Handlers may take fewer arguments than the signal has, and only libffi can
   * call those here. So this replaces even the marshaller that was
   * given, most often from glib-genmarshal, unless libffi may not know the type. */
  builtin_c_marshaller = NULL;
  if (n_params <= 7)
    {
      guint n_wide = 0;

      for (i = 0; i < n_params; i++)
        switch (G_TYPE_FUNDAMENTAL (param_types[i] & ~G_SIGNAL_TYPE_STATIC_SCOPE))
          {
          case G_TYPE_INT64: case G_TYPE_UINT64: case G_TYPE_FLOAT: case G_TYPE_DOUBLE:
            n_wide++;
          }
      if (n_wide <= 2)
        c_marshaller = NULL;
    }
#endif
'''+b)
a='''  node = LOOKUP_SIGNAL_NODE (signal_id);
  if (node)
    {
      node->va_marshaller = va_marshaller;
'''
assert s.count(a)==1
s=s.replace(a,'''  node = LOOKUP_SIGNAL_NODE (signal_id);
#ifdef __wasm__
  if (node && node->c_marshaller == g_cclosure_marshal_generic)
    node = NULL;
#endif
  if (node)
    {
      node->va_marshaller = va_marshaller;
''')
open(p,'w').write(s)
# The watcher of g_test_dbus_up().
p='gio/gtestdbus.c'; s=open(p).read()
a='''  GIOStatus status;

  channel = watcher_init ();
'''
assert s.count(a)==1
s=s.replace(a,'''  GIOStatus status;

#ifdef __wasm__
  /* Without fork(), nothing stops the bus of a test that crashes. */
  return;
#endif

  channel = watcher_init ();
''')
open(p,'w').write(s)
