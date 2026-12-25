# What upstream's CMakeLists.txt does for this platform, with the lists of
# files read from there: CMake itself starts programs with fork().

listed = $(shell sed -n '/^ *set($1 /,/)/p' CMakeLists.txt | grep -o 'src/[a-z0-9_/-]*\.c')
jpeg := $(sort $(filter-out src/tjutil.c,$(call listed,JPEG_SOURCES)))
images := src/rdbmp.c src/rdgif.c src/rdtarga.c src/wrbmp.c src/wrtarga.c src/spng/spng.c \
	$(addprefix src/wrapper/,rdppm-8.c rdppm-12.c rdppm-16.c rdpng-8.c rdpng-12.c rdpng-16.c \
	  wrppm-8.c wrppm-12.c wrppm-16.c wrpng-8.c wrpng-12.c wrpng-16.c \
	  wrgif-8.c wrgif-12.c rdcolmap-8.c rdcolmap-12.c)
turbojpeg := $(jpeg) $(filter-out %.o,$(sort $(call listed,TURBOJPEG_SOURCES) src/spng/spng.c))

override CPPFLAGS += -I. -Isrc -Isrc/spng -DBMP_SUPPORTED -DGIF_SUPPORTED -DPNG_SUPPORTED \
	-DSPNG_STATIC -DPPM_SUPPORTED -DTARGA_SUPPORTED
CFLAGS = -O3 -DNDEBUG
tools := cjpeg djpeg jpegtran tjbench rdjpgcom wrjpgcom
tests := tjunittest example bmpsizetest strtest md5cmp

all: libjpeg.a libturbojpeg.a $(tools)
tests: $(tests)

libjpeg.a: $(jpeg:.c=.o)
libturbojpeg.a: $(turbojpeg:.c=.o)
libimages.a: $(images:.c=.o)
%.a:
	rm -f $@
	$(AR) rcs $@ $^

$(tools) $(tests): %: src/%.o
	$(CC) $(LDFLAGS) -o $@ $^ -lz -lm
cjpeg djpeg: src/rdswitch.o
cjpeg djpeg jpegtran: src/cdjpeg.o
jpegtran: src/rdswitch.o src/transupp.o
cjpeg djpeg bmpsizetest: libimages.a
cjpeg djpeg jpegtran example bmpsizetest: libjpeg.a
tjbench tjunittest: src/tjutil.o libturbojpeg.a
tjunittest: src/md5/md5.o src/md5/md5hl.o
md5cmp: src/md5/md5.o src/md5/md5hl.o
src/md5cmp.o: src/md5/md5cmp.c
	$(CC) $(CPPFLAGS) $(CFLAGS) -c -o $@ $<
