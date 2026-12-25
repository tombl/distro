# `nix run .#gl-demo` serves a page that boots a Wayland compositor whose
# clients, and which itself, draw with OpenGL ES through the browser's WebGL2.
{
  lowland,
  pkgs,
  sdk,
  zlib,
}:

let
  # The compositor and its libraries are on their own branch, gui/wayland.
  display =
    (builtins.getFlake "github:tombl/distro/7035ad4fc7f0086fac52e6c468002c218ec525d1")
    .packages.${pkgs.stdenv.hostPlatform.system};

  gl_xml = pkgs.fetchurl {
    url = "https://raw.githubusercontent.com/KhronosGroup/OpenGL-Registry/6af574a14089ccfee87efe230ebcdd8742859813/xml/gl.xml";
    hash = "sha256-ucos+lxnbpAcINNK80B/FofN4PEzal/3qJdNBMdJStM=";
  };
  mesa-demos = pkgs.fetchgit {
    url = "https://gitlab.freedesktop.org/mesa/demos.git";
    rev = "944dc93e84ce7218913dda14381e461cace0a8a4";
    hash = "sha256-/YNCOWmG21yUu/4/kG8oZ0MJAUR9w8adFxgT4DsWozU=";
  };
  kmscube = pkgs.fetchgit {
    url = "https://gitlab.freedesktop.org/mesa/kmscube.git";
    rev = "f60e50e887d3c49e91ac9b06d8199b36152632fa";
    hash = "sha256-nglbjR7jAbGAs4kXQoHmfiLT7LaJQCvwhCaLzWFk8q4=";
  };
  gl4es = pkgs.fetchFromGitHub {
    owner = "ptitSeb";
    repo = "gl4es";
    rev = "afa2a3466a91b6e84c284e95e7586107c4cbd869";
    hash = "sha256-b+dAYvfndewcrlFxWTPw+cxjSUdLDMp+0G/Oqg22l9k=";
  };
  glmark2 = pkgs.applyPatches {
    src = pkgs.fetchFromGitHub {
      owner = "glmark2";
      repo = "glmark2";
      rev = "22c527cb0556f3a1ac4445aaa52cc532760928d5";
      hash = "sha256-Z2V/M6ypjZr3QWQ9ZJm04LNHtZpS0axWoWRzWmXVHxE=";
    };
    patches = [ ./demo/glmark2.patch ];
  };

  # Mesa's public headers, and libwayland's with those its package leaves out.
  headers = pkgs.runCommand "gl-headers" { nativeBuildInputs = [ pkgs.xz ]; } ''
    mkdir mesa wayland $out
    unpack() { if [ -d "$1" ]; then cp -r "$1"/. "$2"; else tar -xf "$1" -C "$2" --strip-components=1; fi; }
    unpack ${pkgs.mesa.src} mesa
    unpack ${pkgs.wayland.src} wayland
    cp -r mesa/include $out/gl
    mkdir $out/gbm $out/wayland
    cp mesa/src/gbm/main/gbm.h $out/gbm
    cp -r ${display.wayland}/lib $out/wayland
    cp -r ${display.wayland}/include $out/wayland
    chmod -R u+w $out/wayland
    cp wayland/egl/wayland-egl.h wayland/egl/wayland-egl-core.h wayland/cursor/wayland-cursor.h $out/wayland/include
  '';

  environment = {
    GL_XML = gl_xml;
    GL_HEADERS = "${headers}/gl";
    GBM_HEADERS = "${headers}/gbm";
    WAYLAND = "${headers}/wayland";
    WAYLAND_PROTOCOLS = pkgs.wayland-protocols;
    GUEST_CC = "${sdk}/bin/clang";
    GUEST_CXX = "${sdk}/bin/clang++";
    EMCC = "${pkgs.emscripten}/bin/emcc";
  };
  nativeBuildInputs = [
    pkgs.nodejs_26
    pkgs.wayland-scanner
  ];
  setup = ''
    export HOME=$PWD EM_CACHE=$PWD/emcache GUEST_AR=$(ls ${sdk}/bin/*-ar | head -1)
  '';

  libraries = pkgs.stdenvNoCC.mkDerivation {
    name = "webgl";
    src = pkgs.lib.fileset.toSource {
      root = ./.;
      fileset = pkgs.lib.fileset.unions [
        ./build.sh
        ./generate.mjs
        ./guest
        ./host
      ];
    };
    inherit nativeBuildInputs;
    env = environment;
    buildPhase = "${setup} sh build.sh";
    # The guest libraries as other packages expect them, and the host module.
    installPhase = ''
      mkdir -p $out/lib/pkgconfig $out/include $out/webgl
      cp build/lib*.a $out/lib
      cp -r $GL_HEADERS/EGL $GL_HEADERS/GLES2 $GL_HEADERS/GLES3 $GL_HEADERS/KHR $out/include
      cp $GBM_HEADERS/gbm.h $WAYLAND/include/wayland-egl.h $WAYLAND/include/wayland-egl-core.h $out/include
      cp -r host guest build $out/webgl
      describe() {
        printf 'prefix=''${pcfiledir}/../..\nName: %s\nDescription: %s\nVersion: %s\nLibs: -L''${prefix}/lib %s\nCflags: -I''${prefix}/include\n' \
          $1 $1 $2 "$3" >$out/lib/pkgconfig/$1.pc
      }
      describe egl 1.5 "-lEGL -lGLESv2"
      describe glesv2 3.0 "-lGLESv2"
      describe gbm 26.0.0 "-lgbm -lGLESv2"
      describe wayland-egl 18.1.0 "-lwayland-egl"
    '';
  };

  wlroots = display.wlroots.overrideAttrs (old: {
    patches = old.patches ++ [ ./demo/wlroots-gles2.patch ];
    mesonFlags =
      builtins.filter (flag: builtins.match "-D(renderers|allocators)=.*" flag == null) old.mesonFlags
      ++ [
        "-Drenderers=gles2"
        "-Dallocators=gbm,udmabuf"
      ];
    nativeBuildInputs = old.nativeBuildInputs ++ [ pkgs.glslang ];
    propagatedBuildInputs = old.propagatedBuildInputs ++ [ libraries ];
    preConfigure = "export PKG_CONFIG_PATH=${libraries}/lib/pkgconfig:$PKG_CONFIG_PATH";
  });

  demo = pkgs.stdenvNoCC.mkDerivation {
    name = "gl-demo-files";
    src = ./demo;
    inherit nativeBuildInputs;
    env = environment // {
      MESA_DEMOS = mesa-demos;
      KMSCUBE = kmscube;
      GL4ES = gl4es;
      GLMARK2 = glmark2;
      LIBDRM = display.libdrm;
      ZLIB = zlib;
      TINYWL = "${wlroots}/bin/tinywl";
      SIMPLE_SHM = "${display.weston-simple-shm}/bin/weston-simple-shm";
      XKB = "${pkgs.xkeyboard_config}/share/X11/xkb";
    };
    buildPhase = ''
      ${setup}
      mkdir webgl && cp -r ${libraries}/webgl/. webgl && chmod -R u+w webgl
      mkdir webgl/demo && cp *.* webgl/demo
      for script in build build-kmscube build-gl4es build-glmark2 pack-wayland; do sh webgl/demo/$script.sh; done
    '';
    installPhase = ''
      mkdir -p $out/build
      cp -r webgl/demo webgl/host $out
      cd webgl/build
      cp lowland-gl.* bench share isolation es2gears eglgears kmscube glmark2-es2 glmark2.tar wayland.tar $out/build
    '';
  };
in
pkgs.writeShellApplication {
  name = "gl-demo";
  runtimeInputs = [ pkgs.nodejs_26 ];
  text = "exec node ${demo}/demo/serve.mjs ${lowland} ${lowland.rootfs}";
  passthru = { inherit demo libraries wlroots; };
}
