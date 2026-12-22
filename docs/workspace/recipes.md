# Shell recipes

Copy any of these into the terminal. Each one finishes when you close the
pane it opens.

[Home](../README.md) · [The workspace](README.md) · [JavaScript recipes](../recipes/README.md)

## Choose a file and read it

```sh
find /usr/share -type f -print0 | pick -0 | xargs -0 -r preview
```

Type to narrow the list and press Enter. The `-0` flags keep names with spaces
intact. Cancelling writes nothing, so `xargs -r` skips Preview.

## Jump to a directory

```sh
cd "$(find / -xdev -type d 2>/dev/null | pick)"
```

## Watch a signal

```sh
seq 120 | awk '{print $1, sin($1/8), cos($1/8)}' | plot
```

The first column is the x axis. Each other column is a line. An optional
first row names them:

```sh
{ echo "t load"; while :; do echo "$(date +%s) $(cut -d' ' -f1 /proc/loadavg)"; sleep 1; done; } | plot
```

## Turn command output into a table

```sh
ps -o pid,user,vsz,comm | awk '{$1=$1}1' OFS='\t' | preview -t tsv
```

Click a heading to sort. `table` is short for `preview -t tsv`.

## Query with SQLite

```sh
apk add sqlite3
sqlite3 -header -csv :memory: \
  "select 'linux' as kernel, 42 as answer" | preview -t csv
```

## Review a change with Git

```sh
apk add git
mkdir -p ~/project && cd ~/project
git init -b main
echo 'hello' > notes.txt
git add notes.txt
edit notes.txt
git diff | preview -t diff
```

Save a change and close the editor. Preview highlights the diff. Press **q** to return.

## Serve a page and look at it

```sh
mkdir -p ~/www && echo '<h1>It works</h1>' > ~/www/index.html
httpd -p 8080 -h ~/www
view http://localhost:8080/
```

## Render Markdown you just wrote

```sh
printf '# Shopping\n\n- eggs\n- [docs](/usr/share/doc/lowland/README.md)\n' | preview -t md
```

Preview only follows relative links, so the absolute one above stays inert.

## Fetch something from the internet

```sh
apk add curl jq
curl -s https://api.github.com/repos/tombl/distro | jq '{stars: .stargazers_count}'
```
