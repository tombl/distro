cd /home/user/workspace/distro-renderer
nix build .#checks.x86_64-linux.lowland-check-tests-integration -L; echo "integration exit $?"
nix build .#checks.x86_64-linux.browser-tests-check-chromium -L; echo "chromium exit $?"
