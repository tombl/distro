onmessage = async ({ data }) => {
  const root = await navigator.storage.getDirectory();
  const handle = await (await root.getFileHandle("page.html", { create: true })).createSyncAccessHandle();
  handle.truncate(0);
  handle.write(new TextEncoder().encode(data));
  handle.close();
  postMessage("written");
};
