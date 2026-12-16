// The minimal application with the canonical image.
import { bootLinux } from "lowland";
import { rootImage } from "lowland/image";

export const linux = await bootLinux({ image: rootImage() });
