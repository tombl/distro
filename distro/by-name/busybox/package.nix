{
  pkgs,
  stdenv,
  lib,
  debug,
  linux,
  src ? pkgs.fetchFromGitHub {
    owner = "tombl";
    repo = "busybox";
    rev = "b6b6ef7ccfe38536d5eaa623c59de8a275fa9b42";
    hash = "sha256-HvqfXOQiEAGiYy7ZaxQzAGzS7Bj9PvIzjWnDY1lbKmU=";
  },
  vm-test,
}:

stdenv.mkDerivation (finalAttrs: {
  pname = "busybox";
  version = "1.38.0";
  inherit src;

  # busybox builds host tools with HOSTCC during the target build.
  depsBuildBuild = [ pkgs.stdenv.cc ];

  configurePhase = ''
    runHook preConfigure

    config() {
      sed -i "/CONFIG_$1=/d" .config
      sed -i "/CONFIG_$1 is not set/d" .config
      case $2 in
        y|n) echo "CONFIG_$1=$2" >> .config ;;
        *) echo "CONFIG_$1=\"$2\"" >> .config ;;
      esac
    }

    make -j$NIX_BUILD_CORES defconfig
    config STATIC y
    config NOMMU y
    config STATIC_LIBGCC n
    config CROSS_COMPILER_PREFIX llvm-
    config EXTRA_CFLAGS '-I${linux.headers}/include ${lib.optionalString debug "-g"}'
    config EXTRA_LDLIBS c

    config MOUNT y
    config SWITCH_ROOT y
    config CHROOT y
    config ASH y
    config HUSH n
    config SH_IS_ASH y
    config SH_IS_HUSH n
    config SH_IS_NONE n
    config BASH_IS_ASH n
    config BASH_IS_HUSH n
    config BASH_IS_NONE y

    config BOOTCHARTD n
    config CONSPY n
    config CROND y
    config CRONTAB y
    config DEVMEM n
    config FBSPLASH n
    config FTPD y
    config FEATURE_FTPD_AUTHENTICATION n
    config HDPARM n
    config HEXEDIT n
    config HTTPD y
    config IFDOWN y
    config IFUP y
    config INETD n
    config NC y
    config NSENTER n
    config SCRIPT y
    config START_STOP_DAEMON y
    config SWAPOFF n
    config SWAPON n
    # Linux 7.1 removed the CBQ qdisc UAPI which this BusyBox release's tc
    # applet still requires. None of our guest networking uses that applet.
    config TC n
    config TCPSVD y
    config TELNETD n
    config TIME y
    config TS y
    config UDPSVD y
    config WGET y

    config SENDMAIL n
    config REFORMIME n
    config MAKEMIME n
    config POPMAILDIR n

    config INIT n
    config LINUXRC n

    config RUNSV n
    config RUNSVDIR n
    config SVLOGD n

    config HWCLOCK n
    config RTCWAKE n

    # Processes can't share memory. These need shmget() or shmat().
    config FEATURE_IPC_SYSLOG n
    config LOGREAD n
    config IPCRM n

    make -j$NIX_BUILD_CORES oldconfig

    runHook postConfigure
  '';

  buildPhase = ''
    runHook preBuild
    make -j$NIX_BUILD_CORES CC="$CC" HOSTCC="$CC_FOR_BUILD" ${lib.optionalString debug "SKIP_STRIP=y"}
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    make -j$NIX_BUILD_CORES CC="$CC" HOSTCC="$CC_FOR_BUILD" CONFIG_PREFIX=$out install
    runHook postInstall
  '';

  passthru.tests =
    let
      check =
        name: init:
        vm-test.installedTest {
          name = "busybox-${name}";
          inherit init;
          contents = [ finalAttrs.finalPackage ];
        };
    in
    {
      smoke = check "smoke" ./smoke-test.sh;
      processes = check "processes" ./process-test.sh;
      networking = check "networking" ./network-test.sh;
      shell = check "shell" ./shell-test.sh;
      interactive = check "interactive" ./interactive-test.sh;
    };
})
