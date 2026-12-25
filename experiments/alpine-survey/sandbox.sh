# Runs inside the sandbox: abuild's prepare, build and package for one
# APKBUILD, with our SDK as the cross compiler. $1 is where to start.
exec 2>&1
export HOME=/work/home CBUILD=x86_64-alpine-linux-musl CHOST=wasm32-unknown-linux-musl CTARGET=wasm32-unknown-linux-musl
export CARCH=wasm32 CTARGET_ARCH=wasm32 CBUILD_ARCH=x86_64 CLIBC=musl CROSS_COMPILE=wasm32-unknown-linux-musl-
# Alpine's own switch for a cross build: no Python modules, no man pages made by running the program.
export BOOTSTRAP=1
export startdir=/aports/$REPO/$NAME srcdir=/work/src pkgbasedir=/work/pkg SRCDEST=/dl tmpdir=/tmp JOBS="$JOBS" MAKEFLAGS=-j$JOBS
export CFLAGS="-O1" CXXFLAGS="-O1" CPPFLAGS="" LDFLAGS="" SOURCE_DATE_EPOCH=1766600000 TZ=UTC LC_ALL=C.UTF-8 PYTHONDONTWRITEBYTECODE=1
export CMAKE_BUILD_PARALLEL_LEVEL=$JOBS SAMUFLAGS=-j$JOBS NINJAFLAGS=-j$JOBS XDG_DATA_DIRS=/usr/share
for t in ld ar ranlib nm strip objcopy objdump readelf; do export ${t^^}=$CHOST-$t; done
export CC=$CHOST-cc CXX=$CHOST-c++ PKG_CONFIG=$CHOST-pkg-config CONFIG_SITE=/usr/share/config.site CMAKE_TOOLCHAIN_FILE=/usr/share/lowland.cmake
export ACLOCAL_PATH=/usr/share/aclocal
export CC_FOR_BUILD=gcc CXX_FOR_BUILD=g++ BUILD_CC=gcc HOSTCC=gcc HOSTCXX=g++
case " $LW_FIX " in *" gccname "*) export CC_FOR_BUILD=build-gcc CXX_FOR_BUILD=build-g++ BUILD_CC=build-gcc HOSTCC=build-gcc HOSTCXX=build-g++ ;; esac
export CMAKE_GENERATOR=
unset CMAKE_GENERATOR

msg() { echo ">>> $*"; }; warning() { msg "WARNING: $*"; }; error() { msg "ERROR: $*"; }; die() { error "$*"; exit 1; }
want_check() { return 1; }; is_function() { [ "$(type -t "$1")" = function ]; }
options_has() { case " $options " in *" $1 "*) ;; *) return 1 ;; esac; }
amove() { :; }; default_dev() { :; }; default_doc() { :; }; default_lang() { :; }; default_openrc() { :; }; default_static() { :; }
subpackages_has() { case " $subpackages " in *" $1"*) ;; *) return 1 ;; esac; }
cross_compiling() { return 0; }; have_patches() { :; }; abuild-find() { :; }
update_config_sub() { :; }; update_config_guess() { :; }
abuild-tree() { ls -R "$@"; }
abuild-meson() {
    meson setup --prefix=/usr --libdir=/usr/lib --libexecdir=/usr/libexec --bindir=/usr/bin --sbindir=/usr/sbin --includedir=/usr/include \
        --datadir=/usr/share --mandir=/usr/share/man --infodir=/usr/share/info --localedir=/usr/share/locale --sysconfdir=/etc \
        --localstatedir=/var --sharedstatedir=/var/lib --buildtype=plain --auto-features=auto --wrap-mode=nodownload "$@"
}
abuild-muon() { abuild-meson "$@"; }
default_prepare() {
    cd "$builddir" || die "no builddir $builddir"
    local i name
    for i in $source; do
        name=${i%%::*}; name=${name##*/}
        case $name in
            *.patch) patch ${patch_args:--p1} -i "$srcdir/$name" ;;
            *.patch.gz) gunzip -c "$srcdir/$name" | patch ${patch_args:--p1} ;;
            *.patch.xz) unxz -c "$srcdir/$name" | patch ${patch_args:--p1} ;;
        esac || die "patch $name does not apply"
    done
}
prepare() { default_prepare; }; build() { :; }; package() { :; }
phase() { echo "$1" > /work/phase; msg "PHASE $1"; }
refresh_config() {
    find "$srcdir" -name config.sub | while read -r f; do
        sh "$f" $CHOST >/dev/null 2>&1 || { rm -f "$f"; cp /usr/share/survey/config.sub "$f"; msg "updated ${f#$srcdir/}"; }
    done
    find "$srcdir" -name config.guess | while read -r f; do rm -f "$f"; cp /usr/share/survey/config.guess "$f"; done
}

export XML_CATALOG_FILES="$(cat /etc/xml-catalogs 2>/dev/null)"
mkdir -p $srcdir $pkgbasedir $HOME; cd $srcdir
phase unpack
case " $LW_FIX " in *" gccname "*) sed -i -E 's/((BUILD|HOST)_?CC|CC_FOR_BUILD)=("?)gcc/\1=\3build-gcc/g' /work/APKBUILD ;; esac
. /work/APKBUILD
for i in $source; do
    name=${i%%::*}; name=${name##*/}
    case $i in *://*) s=/dl/$name ;; *) s=$startdir/$i ;; esac
    ln -sf "$s" "$srcdir/$name" || exit 1
    case $name in
        *.tar | *.tar.* | *.tgz | *.tbz2 | *.txz) tar --no-same-owner -xf "$s" -C "$srcdir" || exit 1 ;;
        *.zip) unzip -qo "$s" -d "$srcdir" || exit 1 ;;
    esac
done
: "${builddir=$srcdir/$pkgname-$pkgver}"; export pkgdir=$pkgbasedir/$pkgname builddir; mkdir -p "$pkgdir"
[ -d "$builddir" ] && cd "$builddir"
[ -n "$OVERRIDE" ] && . /survey/overrides/$OVERRIDE.sh
set -e
phase prepare; (set -e; prepare)
refresh_config
[ -d "$builddir" ] && cd "$builddir"
phase build; build
[ -d "$builddir" ] && cd "$builddir"
phase package
( set -e; package ) || {
    # Alpine's packaging moves shared libraries and man pages that a static cross build lacks.
    msg "package() failed: trying the plain install"
    cd "$builddir"; for d in . build output builddir _build; do
        [ -f $d/build.ninja ] && { DESTDIR="$pkgdir" ninja -C $d install && break || exit 1; }
        [ -f $d/Makefile ] && { make -C $d DESTDIR="$pkgdir" install && break || exit 1; }
    done
}
phase done
