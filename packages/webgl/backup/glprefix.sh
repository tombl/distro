# Installs the guest GL libraries like a distribution would, for pkg-config
. /home/user/workspace/repo/.amp/in/orb-backup/env.sh
P=/home/user/src/glprefix; B=/home/user/workspace/repo/packages/webgl/build
rm -rf $P; mkdir -p $P/lib/pkgconfig $P/include
cp $B/lib{EGL,GLESv2,gbm,wayland-egl}.a $P/lib; cp $GBM_HEADERS/gbm.h /home/user/src/wayland-src/egl/wayland-egl{,-core}.h $P/include
cp -rL $GL_HEADERS/{EGL,GLES2,GLES3,KHR} $P/include
pc() { printf 'prefix=${pcfiledir}/../..\nName: %s\nDescription: %s\nVersion: %s\nLibs: -L${prefix}/lib %s\nCflags: -I${prefix}/include\n' $1 $1 $2 "$3" > $P/lib/pkgconfig/$1.pc; }
pc egl 1.5 "-lEGL -lGLESv2"; pc glesv2 3.0 "-lGLESv2"; pc gbm 26.0.0 "-lgbm -lGLESv2"; pc wayland-egl 18.1.0 "-lwayland-egl"
