{
  pkgs,
  stdenv,
  src ? pkgs.fetchzip {
    url = "mirror://gnu/grep/grep-3.11.tar.xz";
    hash = "sha256-e4F99gC1JWZEYiUmc7mlSjYdMrbBDxBjwdT4Wv/9oF4=";
  },
  busybox,
  vm-test,
}:

stdenv.mkDerivation (finalAttrs: {
  pname = "grep";
  version = "3.11";
  inherit src;

  configureFlags = [
    "--disable-nls"
  ];

  # LLVM's linear-memory stack grows down. The autoconf and gnulib
  # probes cannot run target code when cross-compiling. Both cache the
  # answer, and gnulib tests the message to decide whether to probe.
  ac_cv_c_stack_direction = "-1";
  sv_cv_stack_direction = "-1";
  sv_cv_stack_direction_msg = "grows down";

  # Keep gnulib's regular Linux VMA lookup. The engine call stack is
  # separate and sigaltstack still returns ENOSYS on wasm.
  postPatch = ''
    substituteInPlace lib/sigsegv.in.h \
      --replace-fail '# define HAVE_STACK_OVERFLOW_RECOVERY 1' '/* No alternate signal stack. */'
  '';

  postFixup = ''
    # The obsolescent egrep/fgrep compatibility wrappers are installed scripts;
    # the generic fixup points them at the build shell, which cannot exist in
    # an APK-installed guest.
    substituteInPlace "$out/bin/egrep" "$out/bin/fgrep" \
      --replace-fail ${pkgs.bashNonInteractive}/bin/bash /bin/sh
  '';

  passthru.apk.replaces = [ "busybox" ];

  passthru.tests = {
    functionality = vm-test.installedTest {
      name = "grep-functionality";
      init = ./functionality-test.sh;
      contents = [
        busybox
        finalAttrs.finalPackage
      ];
    };
  };
})
