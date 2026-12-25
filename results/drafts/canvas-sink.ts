/** Draws a GPU device's output on a canvas, resizing it to the guest's mode. */
export function canvasSink(canvas: HTMLCanvasElement | OffscreenCanvas): DisplaySink {
  const context = canvas.getContext("2d", { alpha: false }) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  assert(context, "the canvas already has another kind of context");
  return {
    present(picture, { x, y, width, height }) {
      const image = new ImageData(picture.data, picture.width);
      if (canvas.width !== image.width || canvas.height !== image.height) {
        canvas.width = image.width;
        canvas.height = image.height;
        context.putImageData(image, 0, 0);
        return;
      }
      context.putImageData(image, 0, 0, x, y, width, height);
    },
    blank() {
      context.clearRect(0, 0, canvas.width, canvas.height);
    },
    cursor(image, hot_x, hot_y) {
      // Only an element has a pointer over it; a worker's canvas does not.
      if (!("style" in canvas)) return;
      if (!image) {
        canvas.style.cursor = "none";
        return;
      }
      const picture = document.createElement("canvas");
      picture.width = image.width;
      picture.height = image.height;
      picture.getContext("2d")!.putImageData(new ImageData(image.data, image.width), 0, 0);
      canvas.style.cursor = `url(${picture.toDataURL()}) ${hot_x} ${hot_y}, default`;
    },
  };
}
