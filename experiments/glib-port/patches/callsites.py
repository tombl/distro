# Rewrites GLib's calls of callbacks to G_CALL(). Run in a clean GLib 2.90.3 tree that has glib/gwasm.h.
import re
def edit(p, *subs):
    s=open(p).read()
    for a,b,n in subs:
        s,c=re.subn(a,b,s)
        assert c==n,(p,a,c)
    assert s.count('#include "config.h"\n')==1,p
    s=s.replace('#include "config.h"\n','#include "config.h"\n#include "glib/gwasm.h"\n')
    open(p,'w').write(s)
edit('glib/garray.c',
 (r'return compare_func \(aa, bb\)','return G_CALL (compare_func, aa, bb)',1),
 (r'copy_func \(data\[i\], copy_func_user_data\)', '(gpointer) G_CALL (copy_func, data[i], copy_func_user_data)',1),
 (r'return data->compare_func \(','return G_CALL (data->compare_func, ',1),
 (r'\(\*func\) \(array->pdata\[i\], user_data\)','G_CALL (func, array->pdata[i], user_data)',1),
 (r'(?<![(*])\bfunc \(array->pdata\[i\], user_data\)', '(gpointer) G_CALL (func, array->pdata[i], user_data)',2))
for p in ('glib/glist.c','glib/gslist.c'):
    edit(p,(r'= func \(list->data, user_data\)','= (gpointer) G_CALL (func, list->data, user_data)',2),
           (r'\(\*func\) \(list->data, user_data\)','G_CALL (func, list->data, user_data)',1),
           (r'\(\(GCompareDataFunc\) (func|compare_func)\) \(',r'G_CALL (\1, ',3))
edit('glib/gqsort.c',(r'\(\*cmp\) \(',r'G_CALL (cmp, ',5))
edit('glib/gqueue.c',(r'(?m)^      func \(list->data, user_data\)','      G_CALL (func, list->data, user_data)',1))
edit('glib/gsequence.c',(r'info->cmp_func \(','G_CALL (info->cmp_func, ',1),(r'(?m)^      func \(iter->data, user_data\)','      G_CALL (func, iter->data, user_data)',1))
edit('glib/gtree.c',(r'tree->key_compare \(','G_CALL (tree->key_compare, ',5),(r'\(\*(func|traverse_func)\) \(',r'G_CALL (\1, ',5))
edit('gobject/gtype.c',(r'(?m)^(\s+)((?:pnode|node)->data->instance\.instance_init) \(',r'\1G_CALL (\2, ',2),
  (r'(?m)^(\s+)(iface->data->iface\.dflt_init) \(',r'\1G_CALL (\2, ',1),
  (r'(?m)^(\s+)(iholder->info->interface_init) \(',r'\1G_CALL (\2, ',1),
  (r'(?m)^(\s+)(node->data->class\.class_init) \(',r'\1G_CALL (\2, ',1))
edit('glib/gtestutils.c',(r'(?m)^(\s+)(tc|test_case)->fixture_(setup|test|teardown) \(',r'\1G_CALL (\2->fixture_\3, ',4))
edit('glib/ghook.c',(r'(?m)^      func \(hook->data\)','      G_CALL (func, hook->data)',1),(r'!func \(hook->data\)','!G_CALL (func, hook->data)',1))
edit('glib/gdataset.c',(r'retval = dup_func \(','retval = (gpointer) G_CALL (dup_func, ',1),(r'(?m)^(\s+)func \(d->data',r'\1G_CALL (func, d->data',1))
edit('glib/ghash.c',(r'\(\* func\) \(','G_CALL (func, ',2))
edit('glib/gnode.c',(r'\bfunc \((node|current), data\)',r'G_CALL (func, \1, data)',17),(r'copy_func \(node->data, data\)','(gpointer) G_CALL (copy_func, node->data, data)',1))
edit('glib/gthread.c',(r'retval = func \(arg\)','retval = (gpointer) G_CALL (func, arg)',1),(r'thread->thread\.func \(','(gpointer) G_CALL (thread->thread.func, ',1))
edit('glib/gthreadpool.c',(r'pool->pool\.func \(','G_CALL (pool->pool.func, ',1))
edit('glib/gmain.c',(r'(?m)^(\s+)(old_cb_funcs|cb_funcs)->(ref|unref) \(',r'\1G_CALL (\2->\3, ',5),(r'once_callback \(user_data\)','G_CALL (once_callback, user_data)',2),(r'again = callback \(user_data\)','again = G_CALL (callback, user_data)',2),
  (r'\(child_watch_callback\) \(','G_CALL (child_watch_callback, ',1))
edit('gobject/gclosure.c',(r'ndata->notify \(','G_CALL (ndata->notify, ',4))
edit('gobject/gobject.c',(r'wdata\.tuple\.notify \(','G_CALL (wdata.tuple.notify, ',1))
edit('gio/gcancellable.c',(r'(?m)^      _callback \(','      G_CALL (_callback, ',1))
edit('gio/gsettingsbackend.c',(r'closure->function \(','G_CALL (closure->function, ',1))
edit('gobject/gsourceclosure.c',(r'= callback \(closure->data\)','= G_CALL (callback, closure->data)',1))
for p in ('glib/gbacktrace.c','gio/gtestdbus.c','glib/gspawn-posix.c'): edit(p)
