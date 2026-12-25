# Lowland display demo, built page

Throwaway branch: the built files of the display demo, so it runs without a build. Not for merging.

    git clone --depth 1 --single-branch -b backup/gui-demo-page https://github.com/tombl/distro gui-demo-page
    cd gui-demo-page
    PORT=8080 node server.js gui.cpio lowland

Open <http://localhost:8080>. Use `localhost`: the page needs the COOP and COEP headers that `server.js` sends, and a secure origin.
In Firefox, first set `javascript.options.wasm_js_promise_integration` to `true` in `about:config`.

Click the picture, then type in the terminal. Alt+F1 switches windows. `/?run=cage%20--%20havoc` starts the cage compositor instead.

Built from tombl/distro `gui/wayland` 3bf694168d7a, which pins tombl/linux b0da937fb45f (`gui/virtio-gpu`) and tombl/musl faecef080b0f.
The files are copies of the ones the public demo served. These exact commands have not been run; see HANDOVER.md on `backup/display`.
