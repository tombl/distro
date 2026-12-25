#!/bin/bash
# usage: ./env.sh <script.mjs> args...   The store paths come from `nix develop .#checks.x86_64-linux.browser-tests-check-webkit -c env`.
export LOWLAND_TEST_ASSETS=/nix/store/gdfhd4if0riz3r2qkdc355d07d6bim1f-lowland-test-assets
export __EGL_VENDOR_LIBRARY_FILENAMES=/nix/store/jg8f97fhfmkpccrm3lsxlavkivpjbs72-mesa-26.2.5/share/glvnd/egl_vendor.d/50_mesa.json LIBGL_DRIVERS_PATH=/nix/store/jg8f97fhfmkpccrm3lsxlavkivpjbs72-mesa-26.2.5/lib/dri LIBGL_ALWAYS_SOFTWARE=1 FONTCONFIG_FILE=/nix/store/2g6xjpjkzi3g83slz71392l5bfpsr0kh-fonts.conf
export PLAYWRIGHT_BROWSERS_PATH=/tmp/browsers PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu-24.04 PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=true
exec /nix/store/ikg1rrgvc36zyy2rbn0plba3l7na28z0-nodejs-26.12.1/bin/node "$@"
