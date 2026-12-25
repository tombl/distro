# VS Code in Lowland, a local copy of the demo

A throwaway branch. Needs Git, zstd, tar, Node, and Chrome or Firefox.

```sh
git clone --depth 1 --single-branch -b demo/vscode-bundle https://github.com/tombl/distro lowland-vscode-demo
cd lowland-vscode-demo
cat lowland-vscode.tar.zst.* | zstd -dc | tar -xf -
node lowland-vscode/serve.mjs 5900
```

Open http://localhost:5900/ and type `code .` in the Terminal. It uses ports
5900 to 5910. For others, give the first one: `node lowland-vscode/serve.mjs 7000`.

The branch's history is replaced each time. To update a clone, stop the server, then in the clone:

```sh
git fetch --depth 1 origin demo/vscode-bundle
git reset --hard FETCH_HEAD
rm -rf lowland-vscode
cat lowland-vscode.tar.zst.* | zstd -dc | tar -xf -
node lowland-vscode/serve.mjs 5900
```

Then reload the page.
