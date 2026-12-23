{
  stdenv,
  view,
  pico,
  command,
}:
stdenv.mkDerivation {
  pname = "${command}-server";
  version = "0.0.0";
  dontUnpack = true;
  buildPhase = ''
    $CC -Os -Wall -ffile-prefix-map=${pico}=pico -I${view}/usr/include -I${pico} \
      -I${./.} ${../. + "/${command}/${command}.c"} ${./http.c} ${pico}/picohttpparser.c -o ${command}
  '';
  installPhase = ''
    install -Dm755 ${command} $out/usr/bin/${command}
  '';
}
