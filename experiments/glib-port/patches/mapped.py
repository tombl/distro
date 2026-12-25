# Lets g_mapped_file_new() read the file where there is no mmap().
p='glib/gmappedfile.c'; s=open(p).read()
def sub(a,b):
    global s
    assert s.count(a)==1,a; s=s.replace(a,b)
sub('''      munmap (file->contents, file->length);
#endif
#ifdef G_OS_WIN32
''','''      munmap (file->contents, file->length);
#elif !defined (G_OS_WIN32)
      g_free (file->contents);
#endif
#ifdef G_OS_WIN32
''')
sub('''				       MAP_PRIVATE, fd, 0);
    }
#endif
''','''				       MAP_PRIVATE, fd, 0);
    }
#elif !defined (G_OS_WIN32)
  /* The mapping is private, so a copy does as well. */
  if ((guint64) st.st_size <= G_MAXSIZE &&
      (file->contents = g_try_malloc0 (st.st_size)) != NULL)
    {
      gssize n;

      while (file->length < (gsize) st.st_size &&
             ((n = pread (fd, file->contents + file->length, st.st_size - file->length, file->length)) > 0 ||
              (n < 0 && errno == EINTR)))
        file->length += MAX (n, 0);

      if (file->length < (gsize) st.st_size && n < 0)
        {
          int save_errno = errno;

          g_free (file->contents);
          file->contents = MAP_FAILED;
          errno = save_errno;
        }
      file->length = st.st_size;
    }
  else
    {
      file->contents = MAP_FAILED;
      errno = ENOMEM;
    }
#endif
''')
open(p,'w').write(s)
