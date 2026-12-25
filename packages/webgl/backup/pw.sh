export __EGL_VENDOR_LIBRARY_FILENAMES=/nix/store/jg8f97fhfmkpccrm3lsxlavkivpjbs72-mesa-26.2.5/share/glvnd/egl_vendor.d/50_mesa.json LIBGL_ALWAYS_SOFTWARE=1 LIBGL_DRIVERS_PATH=/nix/store/jg8f97fhfmkpccrm3lsxlavkivpjbs72-mesa-26.2.5/lib/dri
export LD_LIBRARY_PATH=/nix/store/wwfxbskbriy9w5cyabx4z2sdak6n6jvs-libglvnd-1.7.0/lib:/nix/store/b1l7xgbsd30sxxyg4ky013j2y4m4xrww-mesa-libgbm-26.1.3/lib:/nix/store/jg8f97fhfmkpccrm3lsxlavkivpjbs72-mesa-26.2.5/lib
export PLAYWRIGHT_BROWSERS_PATH=/home/user/src/browsers PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu-24.04 PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=true WEBKIT_DISABLE_DMABUF_RENDERER=1
node /home/user/workspace/repo/.amp/in/orb-backup/pw.mjs "$@"
