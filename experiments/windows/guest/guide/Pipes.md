# Pipes

A graphical tool can take its turn in a pipeline. Try this in a terminal.

```sh
find /usr/share -type f -print0 |
  pick -0 |
  xargs -0 -r preview
```

Type `lic` to narrow the list, move with the arrow keys and press Enter. Pick writes one filename to the pipe. Preview opens it. Press **q** to finish.

The zeroes keep each filename intact, even when it contains a space or a line break. If you cancel, Pick writes nothing and `xargs -r` skips Preview.

## Compare two signals

```sh
seq 120 |
  awk '{print $1, sin($1/8), cos($1/8)}' |
  plot
```

The first column gives the horizontal position. Each remaining column becomes a line. Tap the plot or press an arrow key to compare the values at one sample. End follows the latest sample.

[Working with files](Files.md) · [Lowland](../README.md)
