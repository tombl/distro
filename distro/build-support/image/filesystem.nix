# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
# mkImage's builder: installs an apk.mkSystem into a tree and encodes it as
# the image file.
{
  pkgs,
}:

{
  name,
  system,
}:

let
  # One fakeroot session spans install and encode, so the encoder reads the
  # modes and ownership apk and `files` set rather than ones normalised by a
  # store path between the two, matching how Alpine's own image tooling
  # drives apk.
  script = pkgs.writeText "${name}-image.sh" ''
    root=$PWD/root
    ${system.install}

    # The standard FHS dirs. /root in particular is the root user's home:
    # programs that chdir to it before exec (busybox crond's job children)
    # fail without it.
    mkdir -p root/dev root/mnt root/proc root/root root/run root/sys root/tmp
    chmod 01777 root/tmp

    chown -R 0:0 root
    truncate -s 256M "$out"
    mke2fs -q -t ext4 -d root -F -m 0 "$out"
  '';
in
pkgs.runCommand "${name}.ext4"
  {
    nativeBuildInputs = [
      pkgs.fakeroot
      pkgs.e2fsprogs
    ]
    ++ system.nativeBuildInputs;
  }
  ''
    fakeroot bash -e ${script}
  ''
