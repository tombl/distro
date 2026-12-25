p='lld/docs/WebAssembly.rst'
s=open(p).read()
new='''Linker Scripts
~~~~~~~~~~~~~~

A program that needs to control its own memory layout, such as an operating
system kernel, can describe it with ``--script=<file>`` (or ``-T <file>``).  The
language is a small subset of the one the ELF linker accepts:

- ``SECTIONS`` with output sections, which can have ``AT(...)`` and
  ``ALIGN(...)``, and ``/DISCARD/``.
- ``*(<pattern>...)`` input descriptions, optionally with ``KEEP`` and one of
  ``SORT``, ``SORT_BY_NAME`` and ``SORT_BY_ALIGNMENT`` around all of the
  patterns.  Input files cannot be selected by name.
- Assignments to symbols and to the location counter.  Expressions consist of
  numbers, symbols, ``.``, ``ALIGN(<alignment>)``, ``ADDR(<section>)``, ``+``,
  ``-``, ``<<`` and parentheses.

Everything else is an error.  So is a data segment that the script does not
place, since a program that has a script most likely depends on it for
correctness.

Some things differ from ELF, because of what a WebAssembly module is:

- A script only places data.  Functions do not have addresses in linear memory,
  so a pattern never matches them, and symbols such as ``_stext`` that a script
  defines around ``*(.text)`` mark an empty range.
- Memory is not mapped from a file, so there are no load addresses.  ``AT(...)``
  is accepted if it gives the address the section has anyway.
- Segments whose name starts with ``.bss``, and memory that an output section
  skips by moving the location counter, are not stored in the module.
- Memory is laid out starting where it would without a script.  The stack and
  ``__heap_base`` follow what the script places, unless ``--stack-first`` is
  used.

A script cannot be used with ``--relocatable``, ``-shared`` or ``-pie``, or place
thread-local data.

Weak Undefined Functions
~~~~~~~~~~~~~~~~~~~~~~~~
'''
old='''Weak Undefined Functions
~~~~~~~~~~~~~~~~~~~~~~~~
'''
assert s.count(old)==1
open(p,'w').write(s.replace(old,new))
