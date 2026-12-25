# wlroots with its GLES2 renderer, linked with the GL libraries in ~/src/glprefix
let
  flake = builtins.getFlake "git+file:///home/user/src/wayland";
  wlroots = flake.packages.x86_64-linux.wlroots;
  gl = builtins.path { name = "guest-gl"; path = /home/user/src/glprefix; };
in
wlroots.overrideAttrs (old: {
  src = builtins.path { name = "wlroots-src"; path = /home/user/src/wlroots; filter = p: t: baseNameOf p != ".git"; };
  patches = [ ];
  mesonFlags = builtins.filter (f: builtins.match "-D(renderers|allocators)=.*" f == null) old.mesonFlags
    ++ [ "-Drenderers=gles2" "-Dallocators=gbm,udmabuf" ];
  nativeBuildInputs = old.nativeBuildInputs ++ [ flake.inputs.nixpkgs.legacyPackages.x86_64-linux.glslang ];
  propagatedBuildInputs = old.propagatedBuildInputs ++ [ gl ];
  preConfigure = "export PKG_CONFIG_PATH=${gl}/lib/pkgconfig:$PKG_CONFIG_PATH";
})
