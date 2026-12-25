# What upstream's CMakeLists.txt does for these commands, with the library's
# files read from there: CMake itself starts programs with fork().

library := $(shell \
	sed -n '/^set(poppler_SRCS/,/)/p' CMakeLists.txt | grep -o '[a-z]*/[A-Za-z0-9_]*\.cc') \
	poppler/DCTStream.cc $(wildcard poppler/*.pregenerated.c)
tools := pdfattach pdfdetach pdffonts pdfimages pdfinfo pdfseparate pdftohtml pdftoppm pdftops \
	pdftotext pdfunite
shared := parseargs printencodings sanitychecks HtmlFonts HtmlLinks HtmlOutputDev \
	ImageOutputDev InMemoryFile

override CPPFLAGS += -I. -Ipoppler -Igoo -Iutils $(shell pkg-config --cflags freetype2)
CXXFLAGS = -O2 -DNDEBUG
libraries := $(shell pkg-config --static --libs freetype2 libpng) -ljpeg

all: $(tools)
$(tools): %: utils/%.o libutils.a libpoppler.a
	$(CXX) $(LDFLAGS) -o $@ $^ $(libraries)
# Upstream's test, which "all" leaves out.
image-embedding: %: test/%.o utils/parseargs.o libpoppler.a
	$(CXX) $(LDFLAGS) -o $@ $^ $(libraries)
libpoppler.a: $(addsuffix .o,$(basename $(library)))
libutils.a: $(shared:%=utils/%.o)
%.a:
	rm -f $@
	$(AR) rcs $@ $^
%.o: %.cc
	$(CXX) -std=c++23 $(CPPFLAGS) $(CXXFLAGS) -c -o $@ $<
