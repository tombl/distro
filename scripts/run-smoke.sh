export PLAYWRIGHT_BROWSERS_PATH=$(readlink -f /home/user/workspace/repo/.amp/in/orb-backup/webkit-1.59) PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=true PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu-24.04
export HOME=$(mktemp -d)
export __EGL_VENDOR_LIBRARY_FILENAMES=/nix/store/ind838l07r4zgccwhl0vmg45z94vs0fj-mesa-26.0.5/share/glvnd/egl_vendor.d/50_mesa.json LIBGL_DRIVERS_PATH=/nix/store/ind838l07r4zgccwhl0vmg45z94vs0fj-mesa-26.0.5/lib/dri LIBGL_ALWAYS_SOFTWARE=1
DEBUG=pw:browser timeout 25 node /home/user/workspace/repo/.amp/in/orb-backup/wk-smoke.mjs /home/user/workspace/repo/.amp/in/orb-backup/pw159/node_modules/playwright-core
