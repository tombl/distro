# The build machine's tools: what Alpine's build scripts expect to run.
{ pkgs }:
pkgs.buildEnv {
  name = "survey-tools";
  ignoreCollisions = true;
  pathsToLink = [ "/bin" "/share" "/lib/girepository-1.0" ];
  paths = with pkgs; [
    (lib.hiPrio gcc) (lib.hiPrio coreutils) bashInteractive gnumake autoconf automake libtool gettext gnum4
    (perl.withPackages (p: with p; [ XMLParser JSON HTMLParser PodParser ]))
    (python3.withPackages (p: with p; [ setuptools jinja2 mako docutils markupsafe packaging pyyaml ply pygments six lxml wheel ]))
    cmake ninja meson bison flex gperf pkgconf-unwrapped texinfo help2man xmlto asciidoc asciidoctor scdoc gawk gnused gnugrep
    findutils diffutils patch file which gnutar gzip xz bzip2 zstd lzip unzip zip curl bc rsync gitMinimal intltool nasm yasm
    wayland-scanner glib.dev gobject-introspection.dev doxygen po4a tcl swig autoconf-archive libxslt.bin libxml2.bin
    docbook_xsl docbook_xml_dtd_45 lua5_4 sassc itstool desktop-file-utils shared-mime-info protobuf gengetopt cunit
    util-linux.bin procps bash gtk-doc rpcsvc-proto libxkbcommon ed cpio groff mandoc gdk-pixbuf.dev ruby
    (lib.getDev libtasn1) (lib.getDev orc) xkbcomp (lib.getDev dbus) mkfontscale bdftopcf font-util makedepend libxcvt gtk3.dev
    unixtools.xxd unixtools.hostname bmake samurai sharutils re2c
  ];
}
